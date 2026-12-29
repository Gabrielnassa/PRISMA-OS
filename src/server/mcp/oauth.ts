import crypto from "node:crypto";
import { z } from "zod";
import { many, maybeOne, one, systemCtx, userCtx, withTx } from "../db";
import type { AuthContext } from "../auth/types";
import { isRole } from "../authz/permissions";
import { env } from "../env";
import { NotFoundError, ValidationError } from "../errors";
import { audit, userActor } from "../services/audit";
import { publicBase } from "../services/integration-apps";

/**
 * Login do Claude (e de outros assistentes) no PRISMA OS: OAuth 2.1 com PKCE
 * e registro automático do aplicativo. A pessoa entra com a própria conta e
 * escolhe entre só consultar ou também criar rascunhos. O acesso nunca passa
 * do que o papel dela permite.
 */

export const MCP_SCOPES = ["ler", "escrever"] as const;
export type McpScope = (typeof MCP_SCOPES)[number];
export const MCP_SCOPE_LABELS: Record<McpScope, string> = {
  ler: "Consultar clientes, peças, campanhas e resultados que você acessa",
  escrever: "Criar rascunhos, comentários e anotações em seu nome",
};

const CODE_MINUTES = 5;
const ACCESS_HOURS = 1;
const REFRESH_DAYS = 60;
const MAX_CLIENTS_PER_HOUR = 60;

const hash = (v: string) => crypto.createHash("sha256").update(v).digest("hex");
const newToken = (prefix: string) => `${prefix}_${crypto.randomBytes(32).toString("base64url")}`;

/** Erro no formato do OAuth (RFC 6749): o corpo da resposta traz `error`. */
export class OAuthError extends Error {
  constructor(
    readonly code:
      | "invalid_request"
      | "invalid_client"
      | "invalid_client_metadata"
      | "invalid_redirect_uri"
      | "invalid_grant"
      | "invalid_scope"
      | "invalid_target"
      | "unsupported_grant_type"
      | "temporarily_unavailable",
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}

export function mcpUrls(): { issuer: string; resource: string; metadata: string } | null {
  const base = publicBase().url;
  return base
    ? { issuer: base, resource: `${base}/api/mcp`, metadata: `${base}/.well-known/oauth-protected-resource/api/mcp` }
    : null;
}

export function requireMcpUrls() {
  const urls = mcpUrls();
  if (!urls) throw new ValidationError("Defina APP_URL (o endereço do sistema) para conectar assistentes.");
  return urls;
}

/** Endereços de retorno conhecidos: um registro aberto não pode mandar o acesso para qualquer site. */
const KNOWN_REDIRECTS = [
  "https://claude.ai/api/mcp/auth_callback",
  "https://claude.com/api/mcp/auth_callback",
  "https://chatgpt.com/connector_platform_oauth_redirect",
];

export function isAllowedRedirect(uri: string): boolean {
  let u: URL;
  try {
    u = new URL(uri);
  } catch {
    return false;
  }
  if (u.hash || u.username || u.password) return false;
  // Programas no próprio computador (Claude Code): porta livre, só no endereço local.
  if (u.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname)) return true;
  if (KNOWN_REDIRECTS.includes(uri)) return true;
  if (u.protocol !== "https:") return false;
  return env()
    .MCP_REDIRECT_HOSTS.split(",")
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean)
    .includes(u.hostname);
}

/** No endereço local, a porta muda a cada login; o resto precisa ser igual ao registrado. */
export function redirectMatches(registered: string[], uri: string): boolean {
  if (registered.includes(uri)) return true;
  try {
    const u = new URL(uri);
    if (u.protocol !== "http:") return false;
    return registered.some((r) => {
      const x = new URL(r);
      return x.protocol === "http:" && x.hostname === u.hostname && x.pathname === u.pathname && x.search === u.search;
    });
  } catch {
    return false;
  }
}

const RegisterSchema = z.object({
  client_name: z.string().trim().min(1).max(120).catch("Assistente"),
  redirect_uris: z.array(z.string().max(500)).min(1).max(10),
});

export async function registerClient(raw: unknown): Promise<{ id: string; name: string; redirectUris: string[] }> {
  const parsed = RegisterSchema.safeParse(raw);
  if (!parsed.success) throw new OAuthError("invalid_client_metadata", "Informe client_name e redirect_uris.");
  const { client_name: name, redirect_uris: redirectUris } = parsed.data;
  if (!redirectUris.every(isAllowedRedirect))
    throw new OAuthError("invalid_redirect_uri", "Endereço de retorno não permitido neste servidor.");
  return withTx(systemCtx("mcp.register"), async (tx) => {
    await tx.query("SELECT pg_advisory_xact_lock(hashtext('mcp.register'))");
    const { n } = await one<{ n: number }>(
      tx,
      "SELECT count(*)::int AS n FROM mcp_clients WHERE created_at > now() - interval '1 hour'",
    );
    if (n >= MAX_CLIENTS_PER_HOUR)
      throw new OAuthError("temporarily_unavailable", "Muitos registros. Tente em uma hora.", 429);
    const row = await one<{ id: string }>(
      tx,
      "INSERT INTO mcp_clients (name, redirect_uris) VALUES ($1, $2) RETURNING id",
      [name.replace(/[\u0000-\u001f\u007f<>]/g, " ").trim() || "Assistente", redirectUris],
    );
    return { id: row.id, name, redirectUris };
  });
}

export interface AuthorizeRequest {
  clientId: string;
  clientName: string;
  redirectUri: string;
  redirectHost: string;
  state: string | null;
  codeChallenge: string;
  scopes: McpScope[];
}

export type RawParams = Record<string, string | string[] | undefined>;
const param = (p: RawParams, k: string) => (typeof p[k] === "string" ? (p[k] as string) : undefined);

/** Confere o pedido antes de mostrar a tela de autorização. Erros aqui não redirecionam: o destino não é confiável. */
export async function readAuthorizeRequest(p: RawParams): Promise<AuthorizeRequest> {
  const clientId = param(p, "client_id") ?? "";
  const redirectUri = param(p, "redirect_uri") ?? "";
  if (!z.string().uuid().safeParse(clientId).success)
    throw new ValidationError("Este pedido de conexão não é válido. Comece de novo no Claude.");
  const client = await withTx(systemCtx("mcp.authorize"), (tx) =>
    maybeOne<{ name: string; redirect_uris: string[] }>(
      tx,
      "SELECT name, redirect_uris FROM mcp_clients WHERE id = $1",
      [clientId],
    ),
  );
  if (!client || !redirectMatches(client.redirect_uris, redirectUri) || !isAllowedRedirect(redirectUri))
    throw new ValidationError(
      "Este pedido de conexão não é válido. Remova o conector no Claude, adicione de novo e tente outra vez.",
    );
  if (param(p, "response_type") !== "code") throw new ValidationError("Tipo de conexão não aceito.");
  const codeChallenge = param(p, "code_challenge") ?? "";
  if (param(p, "code_challenge_method") !== "S256" || !/^[A-Za-z0-9_-]{43}$/.test(codeChallenge))
    throw new ValidationError("O aplicativo não enviou a proteção exigida (PKCE S256).");
  const resource = param(p, "resource");
  if (resource && resource.replace(/\/$/, "") !== requireMcpUrls().resource)
    throw new ValidationError("O pedido é para outro endereço. Confira o endereço do conector.");
  const asked = (param(p, "scope") ?? "").split(/\s+/).filter((s): s is McpScope => MCP_SCOPES.includes(s as McpScope));
  return {
    clientId,
    clientName: client.name,
    redirectUri,
    redirectHost: new URL(redirectUri).host,
    state: param(p, "state") ?? null,
    codeChallenge,
    scopes: asked.length ? asked : ["ler"],
  };
}

export function denyUrl(r: AuthorizeRequest): string {
  const u = new URL(r.redirectUri);
  u.searchParams.set("error", "access_denied");
  if (r.state) u.searchParams.set("state", r.state);
  u.searchParams.set("iss", requireMcpUrls().issuer);
  return u.toString();
}

/** A pessoa autorizou: cria a conexão e devolve o endereço de retorno com o código de uso único. */
export async function approve(auth: AuthContext, r: AuthorizeRequest, canWrite: boolean): Promise<string> {
  const code = newToken("pc");
  const scopes: McpScope[] = canWrite && r.scopes.includes("escrever") ? ["ler", "escrever"] : ["ler"];
  await withTx(systemCtx("mcp.approve"), async (tx) => {
    const c = await one<{ id: string }>(
      tx,
      "INSERT INTO mcp_connections (organization_id, user_id, client_id, scopes) VALUES ($1, $2, $3, $4) RETURNING id",
      [auth.organizationId, auth.userId, r.clientId, scopes],
    );
    await tx.query(
      "INSERT INTO mcp_codes (code_hash, connection_id, redirect_uri, code_challenge, expires_at) VALUES ($1, $2, $3, $4, now() + make_interval(mins => $5))",
      [hash(code), c.id, r.redirectUri, r.codeChallenge, CODE_MINUTES],
    );
    await audit(tx, userActor(auth), {
      organizationId: auth.organizationId,
      action: "mcp.connected",
      entityType: "mcp_connection",
      entityId: c.id,
      metadata: { app: r.clientName, scopes },
    });
  });
  const u = new URL(r.redirectUri);
  u.searchParams.set("code", code);
  if (r.state) u.searchParams.set("state", r.state);
  u.searchParams.set("iss", requireMcpUrls().issuer);
  return u.toString();
}

export interface TokenResponse {
  access_token: string;
  token_type: "Bearer";
  expires_in: number;
  refresh_token: string;
  scope: string;
}

async function issue(tx: Parameters<typeof one>[0], connectionId: string, scopes: string[]): Promise<TokenResponse> {
  const access = newToken("pa");
  const refresh = newToken("pr");
  await tx.query(
    `INSERT INTO mcp_tokens (token_hash, connection_id, kind, expires_at) VALUES
       ($1, $3, 'access', now() + make_interval(hours => $4)), ($2, $3, 'refresh', now() + make_interval(days => $5))`,
    [hash(access), hash(refresh), connectionId, ACCESS_HOURS, REFRESH_DAYS],
  );
  return {
    access_token: access,
    token_type: "Bearer",
    expires_in: ACCESS_HOURS * 3600,
    refresh_token: refresh,
    scope: scopes.join(" "),
  };
}

export async function exchangeToken(form: URLSearchParams): Promise<TokenResponse> {
  const get = (k: string) => form.get(k) ?? "";
  const resource = form.get("resource");
  if (resource && resource.replace(/\/$/, "") !== requireMcpUrls().resource)
    throw new OAuthError("invalid_target", "Endereço de destino diferente deste servidor.");
  const clientId = get("client_id");
  if (!z.string().uuid().safeParse(clientId).success)
    throw new OAuthError("invalid_client", "Aplicativo desconhecido.", 401);

  if (get("grant_type") === "authorization_code") {
    // O resultado sai da transação antes de lançar: a revogação por reuso precisa ficar gravada.
    const result = await withTx(systemCtx("mcp.token"), async (tx) => {
      const row = await maybeOne<{
        connection_id: string;
        redirect_uri: string;
        code_challenge: string;
        expired: boolean;
        used: boolean;
        scopes: string[];
      }>(
        tx,
        `SELECT k.connection_id, k.redirect_uri, k.code_challenge, k.expires_at < now() AS expired, k.used_at IS NOT NULL AS used, c.scopes
         FROM mcp_codes k JOIN mcp_connections c ON c.id = k.connection_id
         WHERE k.code_hash = $1 AND c.client_id = $2 AND c.revoked_at IS NULL FOR UPDATE OF k`,
        [hash(get("code")), clientId],
      );
      if (!row) return null;
      if (row.used) {
        await revoke(tx, row.connection_id);
        return null;
      }
      const challenge = crypto.createHash("sha256").update(get("code_verifier")).digest("base64url");
      if (row.expired || row.redirect_uri !== get("redirect_uri") || challenge !== row.code_challenge) return null;
      await tx.query("UPDATE mcp_codes SET used_at = now() WHERE code_hash = $1", [hash(get("code"))]);
      await tx.query("UPDATE mcp_clients SET last_used_at = now() WHERE id = $1", [clientId]);
      return issue(tx, row.connection_id, row.scopes);
    });
    if (!result) throw new OAuthError("invalid_grant", "Código inválido ou vencido. Conecte de novo.");
    return result;
  }

  if (get("grant_type") === "refresh_token") {
    const result = await withTx(systemCtx("mcp.refresh"), async (tx) => {
      const row = await maybeOne<{
        connection_id: string;
        expired: boolean;
        used: boolean;
        late: boolean;
        scopes: string[];
      }>(
        tx,
        `SELECT t.connection_id, t.expires_at < now() AS expired, t.used_at IS NOT NULL AS used,
                coalesce(t.used_at < now() - interval '1 minute', false) AS late, c.scopes
         FROM mcp_tokens t JOIN mcp_connections c ON c.id = t.connection_id
         WHERE t.token_hash = $1 AND t.kind = 'refresh' AND c.client_id = $2 AND c.revoked_at IS NULL FOR UPDATE OF t`,
        [hash(get("refresh_token")), clientId],
      );
      if (!row) return null;
      // Duas renovações quase juntas acontecem (duas janelas abertas); reuso tardio é sinal de chave copiada.
      if (row.late) await revoke(tx, row.connection_id);
      if (row.used || row.expired) return null;
      await tx.query("UPDATE mcp_tokens SET used_at = now() WHERE token_hash = $1", [hash(get("refresh_token"))]);
      return issue(tx, row.connection_id, row.scopes);
    });
    if (!result) throw new OAuthError("invalid_grant", "A conexão terminou. Conecte de novo.");
    return result;
  }
  throw new OAuthError("unsupported_grant_type", "Tipo de renovação não aceito.");
}

async function revoke(tx: Parameters<typeof one>[0], connectionId: string): Promise<void> {
  await tx.query("UPDATE mcp_connections SET revoked_at = now() WHERE id = $1 AND revoked_at IS NULL", [connectionId]);
  await tx.query("DELETE FROM mcp_tokens WHERE connection_id = $1", [connectionId]);
}

export interface McpSession {
  auth: AuthContext;
  connectionId: string;
  clientId: string;
  scopes: McpScope[];
  expiresAt: number;
}

/** Quem está por trás de uma chamada. Papel e situação são conferidos a cada uso, não no momento do login. */
export async function resolveAccessToken(token: string): Promise<McpSession | null> {
  if (!/^pa_[A-Za-z0-9_-]{43}$/.test(token)) return null;
  return withTx(systemCtx("mcp.resolve"), async (tx) => {
    const r = await maybeOne<{
      connection_id: string;
      client_id: string;
      scopes: McpScope[];
      expires_at: Date;
      stale: boolean;
      user_id: string;
      user_name: string;
      email: string;
      organization_id: string;
      organization_name: string;
      role: string;
      is_principal: boolean;
    }>(
      tx,
      `SELECT c.id AS connection_id, c.client_id, c.scopes, t.expires_at,
              c.last_used_at IS NULL OR c.last_used_at < now() - interval '1 minute' AS stale,
              u.id AS user_id, u.name AS user_name, u.email, o.id AS organization_id, o.name AS organization_name, m.role,
              o.principal_user_id IS NOT DISTINCT FROM u.id AS is_principal
       FROM mcp_tokens t
       JOIN mcp_connections c ON c.id = t.connection_id AND c.revoked_at IS NULL
       JOIN users u ON u.id = c.user_id AND u.is_active AND NOT u.must_change_password
       JOIN organizations o ON o.id = c.organization_id
       JOIN memberships m ON m.organization_id = c.organization_id AND m.user_id = c.user_id AND m.deactivated_at IS NULL
       WHERE t.token_hash = $1 AND t.kind = 'access' AND t.expires_at > now()`,
      [hash(token)],
    );
    if (!r || !isRole(r.role)) return null;
    if (r.stale) await tx.query("UPDATE mcp_connections SET last_used_at = now() WHERE id = $1", [r.connection_id]);
    return {
      connectionId: r.connection_id,
      clientId: r.client_id,
      scopes: r.scopes,
      expiresAt: Math.floor(r.expires_at.getTime() / 1000),
      auth: {
        sessionId: r.connection_id,
        userId: r.user_id,
        userName: r.user_name,
        email: r.email,
        organizationId: r.organization_id,
        organizationName: r.organization_name,
        role: r.role,
        mustChangePassword: false,
        isPrincipal: r.is_principal,
      },
    };
  });
}

export interface McpConnection {
  id: string;
  app: string;
  scopes: McpScope[];
  createdAt: string;
  lastUsedAt: string | null;
}

/** Conexões ativas da própria pessoa. */
export async function listConnections(auth: AuthContext): Promise<McpConnection[]> {
  const rows = await withTx(systemCtx("mcp.list"), (tx) =>
    many<{ id: string; app: string; scopes: McpScope[]; created_at: Date; last_used_at: Date | null }>(
      tx,
      `SELECT c.id, k.name AS app, c.scopes, c.created_at, c.last_used_at FROM mcp_connections c JOIN mcp_clients k ON k.id = c.client_id
       WHERE c.organization_id = $1 AND c.user_id = $2 AND c.revoked_at IS NULL
         AND EXISTS (SELECT 1 FROM mcp_tokens t WHERE t.connection_id = c.id AND t.expires_at > now())
       ORDER BY c.created_at DESC`,
      [auth.organizationId, auth.userId],
    ),
  );
  return rows.map((r) => ({
    id: r.id,
    app: r.app,
    scopes: r.scopes,
    createdAt: r.created_at.toISOString(),
    lastUsedAt: r.last_used_at?.toISOString() ?? null,
  }));
}

export async function revokeConnection(auth: AuthContext, id: string): Promise<void> {
  if (!z.string().uuid().safeParse(id).success) throw new NotFoundError("Conexão não encontrada.");
  // Lido como a própria pessoa: ninguém encerra a conexão de outra agência.
  const own = await withTx(userCtx(auth.userId), (tx) =>
    maybeOne(tx, "SELECT 1 FROM mcp_connections WHERE id = $1 AND organization_id = $2 AND revoked_at IS NULL", [
      id,
      auth.organizationId,
    ]),
  );
  if (!own) throw new NotFoundError("Conexão não encontrada.");
  await withTx(systemCtx("mcp.revoke"), async (tx) => {
    await revoke(tx, id);
    await audit(tx, userActor(auth), {
      organizationId: auth.organizationId,
      action: "mcp.revoked",
      entityType: "mcp_connection",
      entityId: id,
    });
  });
}
