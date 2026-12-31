import crypto from "node:crypto";
import { z } from "zod";
import { many, maybeOne, one, systemCtx, userCtx, withTx, type Queryable } from "../db";
import type { AuthContext } from "../auth/types";
import { assertCan } from "../authz/permissions";
import {
  ConflictError,
  IntegrationError,
  IntegrationNotConfiguredError,
  NotFoundError,
  ValidationError,
} from "../errors";
import { open, randomToken, seal, secretsConfigured, sha256 } from "../crypto/secrets";
import { exchangeGoogleCode, googleAuthUrl, googleIdentity, refreshGoogle } from "../integrations/google-oauth";
import {
  SEARCH_CONSOLE_RECONNECT,
  SEARCH_CONSOLE_SCOPE,
  SEARCH_CONSOLE_SCOPES,
  SearchConsoleClient,
} from "../integrations/search-console";
import { plural } from "@/lib/text";
import { audit, userActor } from "./audit";
import { appCredentials, publicBase, redirectUri } from "./integration-apps";

/**
 * Conexão da agência com o Google Search Console. Usa o mesmo app do Google
 * salvo em Integrações, com um login próprio que só pede leitura.
 */

const STATE_TTL_MIN = 15;
/** Prefixo do pedido de login: o endereço de retorno é o mesmo do YouTube e do Google Ads. */
export const SEO_STATE_PREFIX = "seo.";
const tokenContext = (orgId: string, userId: string) => `seo:${orgId}:${userId}`;
const verifierContext = (stateHash: string) => `seo:state:${stateHash}`;

export interface SeoConnection {
  id: string;
  label: string;
  status: "active" | "reconnect";
  lastError: string | null;
  siteCount: number;
}

export interface SeoConnectionState {
  appReady: boolean;
  connected: boolean;
  needsReconnect: boolean;
}

/** Situação, sem detalhes: qualquer pessoa da agência pode saber o que falta. */
export async function seoConnectionState(auth: AuthContext): Promise<SeoConnectionState> {
  assertCan(auth.role, "seo.view");
  const [creds, row] = await Promise.all([
    appCredentials(auth.organizationId, "google").catch(() => null),
    withTx(systemCtx("seo.connection_state"), (tx) =>
      one<{ active: number; broken: number }>(
        tx,
        `SELECT count(*) FILTER (WHERE status = 'active')::int AS active, count(*) FILTER (WHERE status = 'reconnect')::int AS broken
         FROM seo_connections WHERE organization_id = $1`,
        [auth.organizationId],
      ),
    ),
  ]);
  return { appReady: Boolean(creds), connected: row.active > 0, needsReconnect: row.broken > 0 };
}

export async function listSeoConnections(auth: AuthContext): Promise<SeoConnection[]> {
  assertCan(auth.role, "seo.connect");
  const rows = await withTx(userCtx(auth.userId), (tx) =>
    many<{ id: string; label: string; status: "active" | "reconnect"; last_error: string | null; sites: number }>(
      tx,
      `SELECT id, label, status, last_error, cardinality(sites) AS sites FROM seo_connections
       WHERE organization_id = $1 ORDER BY connected_at`,
      [auth.organizationId],
    ),
  );
  return rows.map((r) => ({
    id: r.id,
    label: r.label,
    status: r.status,
    lastError: r.last_error,
    siteCount: r.sites,
  }));
}

async function googleApp(organizationId: string) {
  if (!secretsConfigured())
    throw new IntegrationNotConfiguredError(
      "Antes, defina APP_SECRET_KEY na configuração do servidor (veja o aviso no topo de Integrações).",
    );
  const creds = await appCredentials(organizationId, "google");
  if (!creds)
    throw new IntegrationNotConfiguredError(
      "Salve primeiro o ID do cliente OAuth e a chave secreta do Google em Integrações.",
    );
  return { clientId: creds.publicId, clientSecret: creds.secret };
}

export async function startSeoLogin(auth: AuthContext): Promise<string> {
  assertCan(auth.role, "seo.connect");
  const app = await googleApp(auth.organizationId);
  const base = publicBase();
  const uri = redirectUri("google");
  if (!uri)
    throw new IntegrationNotConfiguredError("Defina APP_URL (o endereço do sistema) na configuração do servidor.");
  if (!base.https && !base.local) throw new IntegrationNotConfiguredError("Este login exige um endereço com HTTPS.");
  const state = `${SEO_STATE_PREFIX}${randomToken()}`;
  const stateHash = sha256(state);
  const verifier = randomToken(48);
  await withTx(userCtx(auth.userId), async (tx) => {
    await tx.query("DELETE FROM seo_oauth_states WHERE user_id = $1 AND (expires_at < now() OR used_at IS NOT NULL)", [
      auth.userId,
    ]);
    await tx.query(
      `INSERT INTO seo_oauth_states (state_hash, organization_id, user_id, verifier_sealed, expires_at)
       VALUES ($1, $2, $3, $4, now() + make_interval(mins => $5))`,
      [stateHash, auth.organizationId, auth.userId, seal(verifier, verifierContext(stateHash)), STATE_TTL_MIN],
    );
  });
  return googleAuthUrl({
    clientId: app.clientId,
    redirectUri: uri,
    state,
    codeChallenge: crypto.createHash("sha256").update(verifier).digest("base64url"),
    scopes: SEARCH_CONSOLE_SCOPES,
  });
}

export async function finishSeoLogin(
  auth: AuthContext,
  input: { code?: string | null; state?: string | null; error?: string | null },
): Promise<{ message: string }> {
  assertCan(auth.role, "seo.connect");
  const stateHash = sha256(input.state ?? "");
  const sealed = await withTx(userCtx(auth.userId), async (tx) => {
    const row = await maybeOne<{ id: string; verifier_sealed: string; expired: boolean; used: boolean }>(
      tx,
      `SELECT id, verifier_sealed, expires_at < now() AS expired, used_at IS NOT NULL AS used FROM seo_oauth_states
       WHERE state_hash = $1 AND organization_id = $2 FOR UPDATE`,
      [stateHash, auth.organizationId],
    );
    if (!row) throw new ValidationError("Este retorno de login não confere. Comece a conexão de novo em Integrações.");
    if (row.used) throw new ConflictError("Este login já foi usado. Comece a conexão de novo.");
    if (row.expired) throw new ConflictError("O login demorou mais de 15 minutos. Comece a conexão de novo.");
    await tx.query("UPDATE seo_oauth_states SET used_at = now() WHERE id = $1", [row.id]);
    return row.verifier_sealed;
  });
  if (input.error || !input.code)
    throw new ValidationError(
      input.error === "access_denied"
        ? "A autorização foi cancelada no Google."
        : "O Google não autorizou a conexão. Tente de novo.",
    );
  const app = await googleApp(auth.organizationId);
  const tokens = await exchangeGoogleCode(
    {
      ...app,
      code: input.code,
      redirectUri: redirectUri("google")!,
      codeVerifier: open(sealed, verifierContext(stateHash)),
    },
    "O login do Google venceu ou já foi usado. Comece a conexão de novo.",
  );
  if (!tokens.scopes.includes(SEARCH_CONSOLE_SCOPE))
    throw new ValidationError(
      "O login não liberou o Search Console. Conecte de novo e marque a permissão de ver os dados.",
    );
  if (!tokens.refreshToken)
    throw new IntegrationError(
      "O Google não liberou o acesso contínuo. Remova o acesso do app na conta Google e conecte de novo.",
      false,
    );
  const user = await googleIdentity(tokens.accessToken);
  const sites = await new SearchConsoleClient(tokens.accessToken).sites();
  await withTx(userCtx(auth.userId), async (tx) => {
    const row = await one<{ id: string }>(
      tx,
      `INSERT INTO seo_connections (organization_id, label, external_user_id, token_sealed, sites, connected_by)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (organization_id, external_user_id) DO UPDATE SET
         label = EXCLUDED.label, token_sealed = EXCLUDED.token_sealed, sites = EXCLUDED.sites, status = 'active', last_error = NULL,
         connected_by = EXCLUDED.connected_by, connected_at = now()
       RETURNING id`,
      [
        auth.organizationId,
        user.name.slice(0, 300),
        user.id,
        seal(tokens.refreshToken!, tokenContext(auth.organizationId, user.id)),
        sites,
        auth.userId,
      ],
    );
    await adoptSites(tx, auth.organizationId, row.id, sites);
    await audit(tx, userActor(auth), {
      organizationId: auth.organizationId,
      action: "seo.connected",
      entityType: "seo_connection",
      entityId: row.id,
      metadata: { account: user.name, sites: sites.length },
    });
  });
  return {
    message: sites.length
      ? `Search Console: conectado como ${user.name}. ${plural(sites.length, "site encontrado", "sites encontrados")}. Ligue cada um em SEO.`
      : `Search Console: conectado como ${user.name}, mas nenhum site apareceu. Peça acesso ao dono do site no Search Console e use Buscar sites.`,
  };
}

/** Sites de clientes que ficaram sem conexão (ou com uma quebrada) passam para a que funciona. */
const adoptSites = (tx: Queryable, organizationId: string, connectionId: string, sites: string[]) =>
  tx.query(
    `UPDATE seo_sites s SET connection_id = $2
     WHERE s.organization_id = $1 AND s.site_url = ANY($3) AND NOT s.is_demo AND s.connection_id IS DISTINCT FROM $2
       AND NOT EXISTS (SELECT 1 FROM seo_connections c WHERE c.id = s.connection_id AND c.status = 'active')`,
    [organizationId, connectionId, sites],
  );

export async function refreshSeoSites(auth: AuthContext): Promise<{ message: string }> {
  assertCan(auth.role, "seo.connect");
  const connections = (await listSeoConnections(auth)).filter((c) => c.status === "active");
  if (!connections.length) throw new ConflictError("Nenhuma conexão ativa com o Search Console. Conecte primeiro.");
  const found = new Set<string>();
  for (const c of connections) {
    const sites = await withReconnect(auth.organizationId, c.id, async () =>
      (await seoClient(auth.organizationId, c.id)).sites(),
    );
    sites.forEach((s) => found.add(s));
    await withTx(userCtx(auth.userId), async (tx) => {
      await tx.query("UPDATE seo_connections SET sites = $2 WHERE id = $1", [c.id, sites]);
      await adoptSites(tx, auth.organizationId, c.id, sites);
    });
  }
  return { message: `${plural(found.size, "site encontrado", "sites encontrados")}.` };
}

export async function disconnectSeo(auth: AuthContext, connectionId: string): Promise<void> {
  assertCan(auth.role, "seo.connect");
  if (!z.string().uuid().safeParse(connectionId).success) throw new NotFoundError("Conexão não encontrada.");
  await withTx(userCtx(auth.userId), async (tx) => {
    const row = await maybeOne<{ label: string }>(
      tx,
      "DELETE FROM seo_connections WHERE id = $1 AND organization_id = $2 RETURNING label",
      [connectionId, auth.organizationId],
    );
    if (!row) throw new NotFoundError("Conexão não encontrada.");
    await audit(tx, userActor(auth), {
      organizationId: auth.organizationId,
      action: "seo.disconnected",
      entityType: "seo_connection",
      entityId: connectionId,
      metadata: { account: row.label },
    });
  });
}

/**
 * Sites que ainda não são de nenhum cliente. Em contexto de sistema porque
 * quem liga o site (Criação) não lê a tabela de conexões; os já ligados ficam
 * de fora, então sites de outros clientes não aparecem.
 */
export async function listAvailableSites(auth: AuthContext): Promise<Array<{ connectionId: string; siteUrl: string }>> {
  assertCan(auth.role, "seo.manage");
  const rows = await withTx(systemCtx("seo.available_sites"), (tx) =>
    many<{ id: string; site: string }>(
      tx,
      `SELECT DISTINCT ON (site) c.id, site FROM seo_connections c CROSS JOIN LATERAL unnest(c.sites) site
       WHERE c.organization_id = $1 AND c.status = 'active'
         AND NOT EXISTS (SELECT 1 FROM seo_sites s WHERE s.organization_id = c.organization_id AND s.site_url = site)
       ORDER BY site, c.connected_at`,
      [auth.organizationId],
    ),
  );
  return rows.map((r) => ({ connectionId: r.id, siteUrl: r.site }));
}

/** Cliente da API com o acesso renovado. Uso interno do servidor e do worker. */
export async function seoClient(organizationId: string, connectionId: string): Promise<SearchConsoleClient> {
  const row = await withTx(systemCtx("seo.token"), (tx) =>
    maybeOne<{ token_sealed: string; external_user_id: string; status: string }>(
      tx,
      "SELECT token_sealed, external_user_id, status FROM seo_connections WHERE id = $1 AND organization_id = $2",
      [connectionId, organizationId],
    ),
  );
  if (!row || row.status !== "active")
    throw new IntegrationError(SEARCH_CONSOLE_RECONNECT, false, { providerCode: "token_invalid" });
  const { accessToken } = await refreshGoogle(
    {
      ...(await googleApp(organizationId)),
      refreshToken: open(row.token_sealed, tokenContext(organizationId, row.external_user_id)),
    },
    SEARCH_CONSOLE_RECONNECT,
  );
  return new SearchConsoleClient(accessToken);
}

/** Se o acesso caiu no meio, a conexão passa a pedir um novo login. */
export async function withReconnect<T>(organizationId: string, connectionId: string, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof IntegrationError && err.code === "token_invalid")
      await withTx(systemCtx("seo.reconnect"), (tx) =>
        tx.query(
          "UPDATE seo_connections SET status = 'reconnect', last_error = $3 WHERE id = $1 AND organization_id = $2",
          [connectionId, organizationId, err.message.slice(0, 1000)],
        ),
      );
    throw err;
  }
}
