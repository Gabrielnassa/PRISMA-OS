import { z } from "zod";
import { many, maybeOne, one, systemCtx, userCtx, withTx, type Queryable } from "../db";
import type { AuthContext } from "../auth/types";
import { assertCan, can } from "../authz/permissions";
import { env } from "../env";
import {
  ConflictError,
  IntegrationError,
  IntegrationNotConfiguredError,
  NotFoundError,
  ValidationError,
} from "../errors";
import { hint, open, randomToken, seal, secretsConfigured, sha256 } from "../crypto/secrets";
import { exchangeMetaCode } from "../integrations/social/meta";
import { inspectToken, MetaAdsClient, metaAdsAuthUrl, WRITE_SCOPE, type AdAccountInfo } from "../integrations/meta-ads";
import { audit, userActor } from "./audit";
import { appCredentials, publicBase, redirectUri } from "./integration-apps";

/**
 * Conexão da agência com a Meta para ler campanhas. Há dois caminhos: o login
 * do Facebook com o app salvo em Integrações, ou o token de um usuário do
 * sistema colado pela administração. O token fica criptografado e só o
 * servidor o abre; a tela vê o nome, a validade e as contas de anúncios.
 */

const STATE_TTL_MIN = 15;
/** Prefixo do pedido de login: o endereço de retorno é o mesmo das redes sociais. */
export const ADS_STATE_PREFIX = "ads.";
const tokenContext = (orgId: string, userId: string) => `ads:${orgId}:meta:${userId}`;

export type ConnectionKind = "user_login" | "system_user";

export interface AdsConnection {
  id: string;
  kind: ConnectionKind;
  label: string;
  tokenHint: string | null;
  /** O token também pode mudar campanhas (ads_management). */
  canChange: boolean;
  status: "active" | "reconnect";
  lastError: string | null;
  expiresAt: string | null;
  accountCount: number;
  accountsAt: string | null;
  connectedByName: string | null;
  connectedAt: string;
}

export interface AdsConnectionState {
  /** As chaves do app da Meta estão salvas. */
  appReady: boolean;
  /** Pelo menos uma conexão funcionando. */
  connected: boolean;
  /** Alguma conexão precisa ser refeita. */
  needsReconnect: boolean;
}

/** Situação da conexão, sem detalhes: qualquer pessoa da agência pode saber o que falta. */
export async function adsConnectionState(auth: AuthContext): Promise<AdsConnectionState> {
  assertCan(auth.role, "ads.view");
  const [creds, row] = await Promise.all([
    appCredentials(auth.organizationId, "meta").catch(() => null),
    withTx(systemCtx("ads.connection_state"), (tx) =>
      one<{ active: number; broken: number }>(
        tx,
        `SELECT count(*) FILTER (WHERE status = 'active')::int AS active, count(*) FILTER (WHERE status = 'reconnect')::int AS broken
         FROM ad_connections WHERE organization_id = $1`,
        [auth.organizationId],
      ),
    ),
  ]);
  return { appReady: Boolean(creds), connected: row.active > 0, needsReconnect: row.broken > 0 };
}

export async function listAdsConnections(auth: AuthContext): Promise<AdsConnection[]> {
  assertCan(auth.role, "ads.connect");
  const rows = await withTx(userCtx(auth.userId), (tx) =>
    many<{
      id: string;
      kind: ConnectionKind;
      label: string;
      token_hint: string | null;
      scopes: string[];
      status: "active" | "reconnect";
      last_error: string | null;
      token_expires_at: Date | null;
      account_count: number;
      accounts_at: Date | null;
      connected_by_name: string | null;
      connected_at: Date;
    }>(
      tx,
      `SELECT c.id, c.kind, c.label, c.token_hint, c.scopes, c.status, c.last_error, c.token_expires_at, jsonb_array_length(c.accounts) AS account_count,
              c.accounts_at, u.name AS connected_by_name, c.connected_at
       FROM ad_connections c LEFT JOIN users u ON u.id = c.connected_by WHERE c.organization_id = $1 ORDER BY c.connected_at`,
      [auth.organizationId],
    ),
  );
  return rows.map((r) => ({
    id: r.id,
    kind: r.kind,
    label: r.label,
    tokenHint: r.token_hint,
    canChange: r.scopes.includes(WRITE_SCOPE),
    status: r.status,
    lastError: r.last_error,
    expiresAt: r.token_expires_at?.toISOString() ?? null,
    accountCount: r.account_count,
    accountsAt: r.accounts_at?.toISOString() ?? null,
    connectedByName: r.connected_by_name,
    connectedAt: r.connected_at.toISOString(),
  }));
}

async function appOrThrow(organizationId: string) {
  if (!secretsConfigured())
    throw new IntegrationNotConfiguredError(
      "Antes, defina APP_SECRET_KEY na configuração do servidor (veja o aviso no topo de Integrações).",
    );
  const creds = await appCredentials(organizationId, "meta");
  if (!creds)
    throw new IntegrationNotConfiguredError(
      "Salve primeiro o ID e a chave secreta do app da Meta, no cartão Instagram e Facebook.",
    );
  return creds;
}

/** Começa o login do Facebook e devolve o endereço para onde a pessoa vai. */
export async function startAdsLogin(auth: AuthContext, opts: { write?: boolean } = {}): Promise<string> {
  assertCan(auth.role, "ads.connect");
  const creds = await appOrThrow(auth.organizationId);
  const base = publicBase();
  const uri = redirectUri("meta");
  if (!uri)
    throw new IntegrationNotConfiguredError(
      "Defina APP_URL (o endereço do sistema) na configuração do servidor, ou use o token de usuário do sistema.",
    );
  if (!base.https && !base.local)
    throw new IntegrationNotConfiguredError(
      "O login do Facebook exige um endereço com HTTPS. Enquanto isso, use o token de usuário do sistema.",
    );
  const state = `${ADS_STATE_PREFIX}${randomToken()}`;
  await withTx(userCtx(auth.userId), async (tx) => {
    await tx.query("DELETE FROM ad_oauth_states WHERE user_id = $1 AND (expires_at < now() OR used_at IS NOT NULL)", [
      auth.userId,
    ]);
    await tx.query(
      "INSERT INTO ad_oauth_states (state_hash, organization_id, user_id, expires_at) VALUES ($1, $2, $3, now() + make_interval(mins => $4))",
      [sha256(state), auth.organizationId, auth.userId, STATE_TTL_MIN],
    );
  });
  return metaAdsAuthUrl({
    appId: creds.publicId,
    redirectUri: uri,
    state,
    version: env().META_ADS_VERSION,
    write: opts.write,
  });
}

/** Volta do login do Facebook: confere o pedido, troca o código pelo token e guarda a conexão. */
export async function finishAdsLogin(
  auth: AuthContext,
  input: { code?: string | null; state?: string | null; error?: string | null },
): Promise<{ message: string }> {
  assertCan(auth.role, "ads.connect");
  await withTx(userCtx(auth.userId), async (tx) => {
    const row = await maybeOne<{ id: string; expired: boolean; used: boolean }>(
      tx,
      `SELECT id, expires_at < now() AS expired, used_at IS NOT NULL AS used FROM ad_oauth_states
       WHERE state_hash = $1 AND organization_id = $2 FOR UPDATE`,
      [sha256(input.state ?? ""), auth.organizationId],
    );
    if (!row) throw new ValidationError("Este retorno de login não confere. Comece a conexão de novo em Integrações.");
    if (row.used) throw new ConflictError("Este login já foi usado. Comece a conexão de novo.");
    if (row.expired) throw new ConflictError("O login demorou mais de 15 minutos. Comece a conexão de novo.");
    await tx.query("UPDATE ad_oauth_states SET used_at = now() WHERE id = $1", [row.id]);
  });
  if (input.error || !input.code)
    throw new ValidationError(
      input.error === "access_denied" || input.error === "user_denied"
        ? "A autorização foi cancelada no Facebook."
        : "O Facebook não autorizou a conexão. Tente de novo.",
    );
  const creds = await appOrThrow(auth.organizationId);
  const { userToken } = await exchangeMetaCode({
    appId: creds.publicId,
    appSecret: creds.secret,
    redirectUri: redirectUri("meta")!,
    code: input.code,
    version: env().META_ADS_VERSION,
  });
  return saveConnection(auth, "user_login", userToken, creds);
}

/** Guarda o token de um usuário do sistema, gerado no Gerenciador de Negócios para o app da agência. */
export async function connectSystemUser(auth: AuthContext, rawToken: string): Promise<{ message: string }> {
  assertCan(auth.role, "ads.connect");
  const token = rawToken.trim();
  if (token.length < 40 || token.length > 1000 || !/^[A-Za-z0-9_|-]+$/.test(token))
    throw new ValidationError("O token parece incompleto. Copie o token inteiro, sem espaços.", {
      token: "Token incompleto.",
    });
  return saveConnection(auth, "system_user", token, await appOrThrow(auth.organizationId));
}

async function saveConnection(
  auth: AuthContext,
  kind: ConnectionKind,
  token: string,
  creds: { publicId: string; secret: string },
): Promise<{ message: string }> {
  const version = env().META_ADS_VERSION;
  const info = await inspectToken({ token, appId: creds.publicId, appSecret: creds.secret, version });
  if (!info.valid) throw new ValidationError("A Meta diz que este token não vale mais. Gere outro e tente de novo.");
  if (info.appId !== creds.publicId)
    throw new ValidationError(
      "Este token foi gerado para outro app. No Gerenciador de Negócios, escolha o mesmo app salvo em Integrações.",
    );
  if (!info.scopes.includes("ads_read"))
    throw new ValidationError(
      kind === "system_user"
        ? "O token não tem a permissão ads_read. Gere outro marcando ads_read e business_management."
        : "O login não liberou a leitura de anúncios (ads_read). Conecte de novo e aceite todas as permissões.",
    );
  const client = new MetaAdsClient({ token, appSecret: creds.secret, version });
  const me = await client.me();
  const accounts = await client.adAccounts();
  await withTx(userCtx(auth.userId), async (tx) => {
    const row = await one<{ id: string }>(
      tx,
      `INSERT INTO ad_connections (organization_id, kind, label, external_user_id, token_sealed, token_hint, scopes, token_expires_at, accounts, accounts_at, connected_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, now(), $10)
       ON CONFLICT (organization_id, platform, external_user_id) DO UPDATE SET
         kind = EXCLUDED.kind, label = EXCLUDED.label, token_sealed = EXCLUDED.token_sealed, token_hint = EXCLUDED.token_hint, scopes = EXCLUDED.scopes,
         token_expires_at = EXCLUDED.token_expires_at, accounts = EXCLUDED.accounts, accounts_at = now(), status = 'active', last_error = NULL,
         connected_by = EXCLUDED.connected_by, connected_at = now()
       RETURNING id`,
      [
        auth.organizationId,
        kind,
        me.name.slice(0, 300),
        me.id,
        seal(token, tokenContext(auth.organizationId, me.id)),
        hint(token),
        info.scopes,
        info.expiresAt?.toISOString() ?? null,
        JSON.stringify(accounts),
        auth.userId,
      ],
    );
    await adoptAccounts(tx, auth.organizationId, row.id, accounts);
    await audit(tx, userActor(auth), {
      organizationId: auth.organizationId,
      action: "ads.connected",
      entityType: "ad_connection",
      entityId: row.id,
      metadata: { kind, account: me.name, adAccounts: accounts.length },
    });
  });
  return {
    message: accounts.length
      ? `Meta conectada como ${me.name}. ${accounts.length === 1 ? "1 conta de anúncios encontrada" : `${accounts.length} contas de anúncios encontradas`}. Ligue cada uma na aba Tráfego do cliente.`
      : `Meta conectada como ${me.name}, mas nenhuma conta de anúncios apareceu. Dê acesso às contas no Gerenciador de Negócios e use Buscar contas.`,
  };
}

/** Contas já ligadas a clientes que ficaram sem conexão (ou com uma quebrada) passam para a que funciona. */
async function adoptAccounts(tx: Queryable, organizationId: string, connectionId: string, accounts: AdAccountInfo[]) {
  await tx.query(
    `UPDATE ad_accounts a SET connection_id = $2
     WHERE a.organization_id = $1 AND a.external_id = ANY($3) AND NOT a.is_demo AND a.connection_id IS DISTINCT FROM $2
       AND NOT EXISTS (SELECT 1 FROM ad_connections c WHERE c.id = a.connection_id AND c.status = 'active')`,
    [organizationId, connectionId, accounts.map((a) => a.id)],
  );
}

export async function disconnectAds(auth: AuthContext, connectionId: string): Promise<void> {
  assertCan(auth.role, "ads.connect");
  if (!z.string().uuid().safeParse(connectionId).success) throw new NotFoundError("Conexão não encontrada.");
  await withTx(userCtx(auth.userId), async (tx) => {
    const row = await maybeOne<{ label: string }>(
      tx,
      "DELETE FROM ad_connections WHERE id = $1 AND organization_id = $2 RETURNING label",
      [connectionId, auth.organizationId],
    );
    if (!row) throw new NotFoundError("Conexão não encontrada.");
    await audit(tx, userActor(auth), {
      organizationId: auth.organizationId,
      action: "ads.disconnected",
      entityType: "ad_connection",
      entityId: connectionId,
      metadata: { account: row.label },
    });
  });
}

/** Busca de novo as contas de anúncios que as conexões enxergam (ex.: um cliente acabou de dar acesso). */
export async function refreshAdAccounts(auth: AuthContext): Promise<{ message: string }> {
  assertCan(auth.role, "ads.connect");
  const connections = await withTx(userCtx(auth.userId), (tx) =>
    many<{ id: string }>(tx, "SELECT id FROM ad_connections WHERE organization_id = $1 AND status = 'active'", [
      auth.organizationId,
    ]),
  );
  if (connections.length === 0) throw new ConflictError("Nenhuma conexão ativa com a Meta. Conecte primeiro.");
  let total = 0;
  for (const c of connections) {
    try {
      const { client } = await connectionClient(auth.organizationId, c.id);
      const accounts = await client.adAccounts();
      total += accounts.length;
      await withTx(userCtx(auth.userId), async (tx) => {
        await tx.query("UPDATE ad_connections SET accounts = $2, accounts_at = now() WHERE id = $1", [
          c.id,
          JSON.stringify(accounts),
        ]);
        await adoptAccounts(tx, auth.organizationId, c.id, accounts);
      });
    } catch (err) {
      if (err instanceof IntegrationError && err.code === "token_invalid")
        await markAdsReconnect(auth.organizationId, c.id, err.message);
      throw err;
    }
  }
  return { message: total === 1 ? "1 conta de anúncios encontrada." : `${total} contas de anúncios encontradas.` };
}

export interface AvailableAccount {
  connectionId: string;
  externalId: string;
  name: string;
  currency: string;
  timezone: string;
  business: string | null;
}

/**
 * Contas que ainda não são de nenhum cliente. Roda em contexto de sistema
 * porque quem liga a conta (Criação) não lê a tabela de conexões; as contas já
 * ligadas ficam de fora, então nomes de outros clientes não aparecem.
 */
export async function listAvailableAccounts(auth: AuthContext): Promise<AvailableAccount[]> {
  assertCan(auth.role, "ads.manage");
  const rows = await withTx(systemCtx("ads.available_accounts"), (tx) =>
    many<{ id: string; account: AdAccountInfo }>(
      tx,
      `SELECT DISTINCT ON (acc->>'id') c.id, acc AS account
       FROM ad_connections c CROSS JOIN LATERAL jsonb_array_elements(c.accounts) acc
       WHERE c.organization_id = $1 AND c.status = 'active'
         AND NOT EXISTS (SELECT 1 FROM ad_accounts a WHERE a.organization_id = c.organization_id AND a.external_id = acc->>'id')
       ORDER BY acc->>'id', c.connected_at`,
      [auth.organizationId],
    ),
  );
  return rows
    .map((r) => ({
      connectionId: r.id,
      externalId: r.account.id,
      name: r.account.name,
      currency: r.account.currency,
      timezone: r.account.timezone,
      business: r.account.business,
    }))
    .sort((a, b) => a.name.localeCompare(b.name, "pt-BR"));
}

/** Cliente da API com o token aberto. Uso interno do servidor e do worker. */
export async function connectionClient(
  organizationId: string,
  connectionId: string,
): Promise<{ client: MetaAdsClient; label: string; scopes: string[] }> {
  const row = await withTx(systemCtx("ads.token"), (tx) =>
    maybeOne<{ token_sealed: string; external_user_id: string; status: string; label: string; scopes: string[] }>(
      tx,
      "SELECT token_sealed, external_user_id, status, label, scopes FROM ad_connections WHERE id = $1 AND organization_id = $2",
      [connectionId, organizationId],
    ),
  );
  if (!row || row.status !== "active")
    throw new IntegrationError("A conexão com a Meta precisa ser refeita em Integrações.", false, {
      providerCode: "token_invalid",
    });
  const creds = await appCredentials(organizationId, "meta");
  if (!creds)
    throw new IntegrationNotConfiguredError("As chaves do app da Meta foram removidas de Integrações. Salve de novo.");
  return {
    client: new MetaAdsClient({
      token: open(row.token_sealed, tokenContext(organizationId, row.external_user_id)),
      appSecret: creds.secret,
      version: env().META_ADS_VERSION,
    }),
    label: row.label,
    scopes: row.scopes,
  };
}

export async function markAdsReconnect(organizationId: string, connectionId: string, message: string): Promise<void> {
  await withTx(systemCtx("ads.reconnect"), (tx) =>
    tx.query(
      "UPDATE ad_connections SET status = 'reconnect', last_error = coalesce(last_error, $3) WHERE id = $1 AND organization_id = $2",
      [connectionId, organizationId, message.slice(0, 1000)],
    ),
  );
}

/** O que falta para ver campanhas, na ordem certa, para as telas vazias. */
export function nextConnectionStep(auth: AuthContext, state: AdsConnectionState): string {
  const admin = can(auth.role, "ads.connect");
  if (!state.connected)
    return admin
      ? state.needsReconnect
        ? "A conexão com a Meta caiu. Conecte de novo em Integrações."
        : "Conecte a conta da Meta da agência em Integrações."
      : "Peça para a administração conectar a Meta em Integrações.";
  return "Abra um cliente, aba Tráfego, e ligue a conta de anúncios dele.";
}
