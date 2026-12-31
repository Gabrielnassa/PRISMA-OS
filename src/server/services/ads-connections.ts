import crypto from "node:crypto";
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
import type { AdAccountInfo, AdsReader } from "../integrations/ads-reader";
import { GOOGLE_ADS_RECONNECT, GOOGLE_ADS_SCOPE, GOOGLE_ADS_SCOPES, GoogleAdsClient } from "../integrations/google-ads";
import { exchangeGoogleCode, googleAuthUrl, googleIdentity, refreshGoogle } from "../integrations/google-oauth";
import { inspectToken, MetaAdsClient, metaAdsAuthUrl, WRITE_SCOPE } from "../integrations/meta-ads";
import { exchangeTikTokAdsCode, TikTokAdsClient, tiktokAdsAuthUrl } from "../integrations/tiktok-ads";
import { AD_PLATFORMS, PLATFORM_INFO, type AdPlatform } from "@/lib/ads/platforms";
import { audit, userActor } from "./audit";
import { appCredentials, publicBase, redirectUri, type AppProvider } from "./integration-apps";

/**
 * Conexões da agência para ler campanhas: Meta, Google Ads e TikTok Ads. Na
 * Meta há dois caminhos: o login do Facebook com o app salvo em Integrações,
 * ou o token de um usuário do sistema colado pela administração; nas outras,
 * só o login. O acesso fica criptografado e só o servidor o abre; a tela vê o
 * nome, a validade e as contas de anúncios.
 */

const STATE_TTL_MIN = 15;
/** Prefixo do pedido de login: o endereço de retorno é o mesmo das redes sociais. */
export const ADS_STATE_PREFIX = "ads.";
const tokenContext = (orgId: string, platform: AdPlatform, userId: string) => `ads:${orgId}:${platform}:${userId}`;
const verifierContext = (stateHash: string) => `ads:state:${stateHash}`;

/** Qual app salvo em Integrações cada plataforma usa. */
export const ADS_APP: Record<AdPlatform, AppProvider> = { meta: "meta", google: "google", tiktok: "tiktok_ads" };
const APP_MISSING: Record<AdPlatform, string> = {
  meta: "Salve primeiro o ID e a chave secreta do app da Meta, no cartão Instagram e Facebook.",
  google: "Salve primeiro o ID do cliente OAuth e a chave secreta do Google, no cartão YouTube, Google Ads e SEO.",
  tiktok: "Salve primeiro o App ID e o Secret do app do TikTok for Business, no cartão TikTok Ads.",
};

export type ConnectionKind = "user_login" | "system_user";

export interface AdsConnection {
  id: string;
  platform: AdPlatform;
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

export interface PlatformConnectionState {
  /** As chaves do app da plataforma estão salvas. */
  appReady: boolean;
  /** Pelo menos uma conexão funcionando. */
  connected: boolean;
  /** Alguma conexão precisa ser refeita. */
  needsReconnect: boolean;
}

export interface AdsConnectionState {
  /** Alguma plataforma funcionando. */
  connected: boolean;
  needsReconnect: boolean;
  platforms: Record<AdPlatform, PlatformConnectionState>;
}

/** Situação da conexão, sem detalhes: qualquer pessoa da agência pode saber o que falta. */
export async function adsConnectionState(auth: AuthContext): Promise<AdsConnectionState> {
  assertCan(auth.role, "ads.view");
  const [ready, rows] = await Promise.all([
    Promise.all(AD_PLATFORMS.map((p) => appCredentials(auth.organizationId, ADS_APP[p]).catch(() => null))),
    withTx(systemCtx("ads.connection_state"), (tx) =>
      many<{ platform: AdPlatform; active: number; broken: number }>(
        tx,
        `SELECT platform, count(*) FILTER (WHERE status = 'active')::int AS active, count(*) FILTER (WHERE status = 'reconnect')::int AS broken
         FROM ad_connections WHERE organization_id = $1 GROUP BY platform`,
        [auth.organizationId],
      ),
    ),
  ]);
  const platforms = Object.fromEntries(
    AD_PLATFORMS.map((p, i) => {
      const row = rows.find((r) => r.platform === p);
      return [
        p,
        { appReady: Boolean(ready[i]), connected: (row?.active ?? 0) > 0, needsReconnect: (row?.broken ?? 0) > 0 },
      ];
    }),
  ) as Record<AdPlatform, PlatformConnectionState>;
  const all = Object.values(platforms);
  return { connected: all.some((p) => p.connected), needsReconnect: all.some((p) => p.needsReconnect), platforms };
}

export async function listAdsConnections(auth: AuthContext): Promise<AdsConnection[]> {
  assertCan(auth.role, "ads.connect");
  const rows = await withTx(userCtx(auth.userId), (tx) =>
    many<{
      id: string;
      platform: AdPlatform;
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
      `SELECT c.id, c.platform, c.kind, c.label, c.token_hint, c.scopes, c.status, c.last_error, c.token_expires_at, jsonb_array_length(c.accounts) AS account_count,
              c.accounts_at, u.name AS connected_by_name, c.connected_at
       FROM ad_connections c LEFT JOIN users u ON u.id = c.connected_by WHERE c.organization_id = $1 ORDER BY c.connected_at`,
      [auth.organizationId],
    ),
  );
  return rows.map((r) => ({
    id: r.id,
    platform: r.platform,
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

async function appOrThrow(organizationId: string, platform: AdPlatform) {
  if (!secretsConfigured())
    throw new IntegrationNotConfiguredError(
      "Antes, defina APP_SECRET_KEY na configuração do servidor (veja o aviso no topo de Integrações).",
    );
  const creds = await appCredentials(organizationId, ADS_APP[platform]);
  if (!creds) throw new IntegrationNotConfiguredError(APP_MISSING[platform]);
  return creds;
}

/** Começa o login da plataforma e devolve o endereço para onde a pessoa vai. */
export async function startAdsLogin(
  auth: AuthContext,
  opts: { platform?: AdPlatform; write?: boolean } = {},
): Promise<string> {
  assertCan(auth.role, "ads.connect");
  const platform = opts.platform ?? "meta";
  const creds = await appOrThrow(auth.organizationId, platform);
  const base = publicBase();
  const uri = redirectUri(ADS_APP[platform]);
  const instead = platform === "meta" ? " Enquanto isso, use o token de usuário do sistema." : "";
  if (!uri)
    throw new IntegrationNotConfiguredError(
      `Defina APP_URL (o endereço do sistema) na configuração do servidor.${instead}`,
    );
  if (!base.https && !base.local)
    throw new IntegrationNotConfiguredError(`Este login exige um endereço com HTTPS.${instead}`);
  const state = `${ADS_STATE_PREFIX}${randomToken()}`;
  const stateHash = sha256(state);
  const verifier = platform === "google" ? randomToken(48) : null;
  await withTx(userCtx(auth.userId), async (tx) => {
    await tx.query("DELETE FROM ad_oauth_states WHERE user_id = $1 AND (expires_at < now() OR used_at IS NOT NULL)", [
      auth.userId,
    ]);
    await tx.query(
      `INSERT INTO ad_oauth_states (state_hash, organization_id, user_id, platform, verifier_sealed, expires_at)
       VALUES ($1, $2, $3, $4, $5, now() + make_interval(mins => $6))`,
      [
        stateHash,
        auth.organizationId,
        auth.userId,
        platform,
        verifier ? seal(verifier, verifierContext(stateHash)) : null,
        STATE_TTL_MIN,
      ],
    );
  });
  if (platform === "google")
    return googleAuthUrl({
      clientId: creds.publicId,
      redirectUri: uri,
      state,
      codeChallenge: crypto.createHash("sha256").update(verifier!).digest("base64url"),
      scopes: GOOGLE_ADS_SCOPES,
    });
  if (platform === "tiktok") return tiktokAdsAuthUrl({ appId: creds.publicId, redirectUri: uri, state });
  return metaAdsAuthUrl({
    appId: creds.publicId,
    redirectUri: uri,
    state,
    version: env().META_ADS_VERSION,
    write: opts.write,
  });
}

const CANCELLED = new Set(["access_denied", "user_denied"]);
const LOGIN_NAME: Record<AdPlatform, string> = { meta: "Facebook", google: "Google", tiktok: "TikTok" };

/** Volta do login: confere o pedido, troca o código pelo acesso e guarda a conexão. */
export async function finishAdsLogin(
  auth: AuthContext,
  input: { code?: string | null; state?: string | null; error?: string | null },
): Promise<{ message: string }> {
  assertCan(auth.role, "ads.connect");
  const stateHash = sha256(input.state ?? "");
  const { platform, verifier_sealed } = await withTx(userCtx(auth.userId), async (tx) => {
    const row = await maybeOne<{
      id: string;
      platform: AdPlatform;
      verifier_sealed: string | null;
      expired: boolean;
      used: boolean;
    }>(
      tx,
      `SELECT id, platform, verifier_sealed, expires_at < now() AS expired, used_at IS NOT NULL AS used FROM ad_oauth_states
       WHERE state_hash = $1 AND organization_id = $2 FOR UPDATE`,
      [stateHash, auth.organizationId],
    );
    if (!row) throw new ValidationError("Este retorno de login não confere. Comece a conexão de novo em Integrações.");
    if (row.used) throw new ConflictError("Este login já foi usado. Comece a conexão de novo.");
    if (row.expired) throw new ConflictError("O login demorou mais de 15 minutos. Comece a conexão de novo.");
    await tx.query("UPDATE ad_oauth_states SET used_at = now() WHERE id = $1", [row.id]);
    return row;
  });
  if (input.error || !input.code)
    throw new ValidationError(
      input.error && CANCELLED.has(input.error)
        ? `A autorização foi cancelada no ${LOGIN_NAME[platform]}.`
        : `O ${LOGIN_NAME[platform]} não autorizou a conexão. Tente de novo.`,
    );
  const creds = await appOrThrow(auth.organizationId, platform);
  if (platform === "google") {
    const tokens = await exchangeGoogleCode(
      {
        clientId: creds.publicId,
        clientSecret: creds.secret,
        code: input.code,
        redirectUri: redirectUri("google")!,
        codeVerifier: verifier_sealed ? open(verifier_sealed, verifierContext(stateHash)) : "",
      },
      "O login do Google venceu ou já foi usado. Comece a conexão de novo.",
    );
    if (!tokens.scopes.includes(GOOGLE_ADS_SCOPE))
      throw new ValidationError(
        "O login não liberou o Google Ads. Conecte de novo e marque a permissão de gerenciar campanhas (o PRISMA só lê).",
      );
    if (!tokens.refreshToken)
      throw new IntegrationError(
        "O Google não liberou o acesso contínuo. Remova o acesso do app na conta Google e conecte de novo.",
        false,
      );
    const user = await googleIdentity(tokens.accessToken);
    return storeConnection(auth, {
      platform,
      kind: "user_login",
      client: new GoogleAdsClient({ token: tokens.accessToken, version: env().GOOGLE_ADS_VERSION, user }),
      secret: tokens.refreshToken,
      scopes: tokens.scopes,
      expiresAt: null,
    });
  }
  if (platform === "tiktok") {
    const { token, scopes } = await exchangeTikTokAdsCode({
      appId: creds.publicId,
      secret: creds.secret,
      code: input.code,
    });
    return storeConnection(auth, {
      platform,
      kind: "user_login",
      client: new TikTokAdsClient({ token, appId: creds.publicId, secret: creds.secret }),
      secret: token,
      scopes,
      expiresAt: null,
    });
  }
  const { userToken } = await exchangeMetaCode({
    appId: creds.publicId,
    appSecret: creds.secret,
    redirectUri: redirectUri("meta")!,
    code: input.code,
    version: env().META_ADS_VERSION,
  });
  return saveMetaConnection(auth, "user_login", userToken, creds);
}

/** Guarda o token de um usuário do sistema, gerado no Gerenciador de Negócios para o app da agência. */
export async function connectSystemUser(auth: AuthContext, rawToken: string): Promise<{ message: string }> {
  assertCan(auth.role, "ads.connect");
  const token = rawToken.trim();
  if (token.length < 40 || token.length > 1000 || !/^[A-Za-z0-9_|-]+$/.test(token))
    throw new ValidationError("O token parece incompleto. Copie o token inteiro, sem espaços.", {
      token: "Token incompleto.",
    });
  return saveMetaConnection(auth, "system_user", token, await appOrThrow(auth.organizationId, "meta"));
}

async function saveMetaConnection(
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
  return storeConnection(auth, {
    platform: "meta",
    kind,
    client: new MetaAdsClient({ token, appSecret: creds.secret, version }),
    secret: token,
    scopes: info.scopes,
    expiresAt: info.expiresAt,
  });
}

const NO_ACCOUNTS: Record<AdPlatform, string> = {
  meta: "Dê acesso às contas no Gerenciador de Negócios e use Buscar contas.",
  google: "Entre com uma conta Google que acesse o Google Ads, ou aceite o convite da conta, e use Buscar contas.",
  tiktok: "No login do TikTok, marque as contas que o Prisma pode ler e conecte de novo.",
};

/** Lê quem entrou e as contas visíveis, e guarda o acesso criptografado. */
async function storeConnection(
  auth: AuthContext,
  c: {
    platform: AdPlatform;
    kind: ConnectionKind;
    client: AdsReader;
    /** O que fica guardado: o token; no Google, o que renova o acesso. */
    secret: string;
    scopes: string[];
    expiresAt: Date | null;
  },
): Promise<{ message: string }> {
  const { platform, kind } = c;
  const me = await c.client.me();
  const accounts = await c.client.adAccounts();
  await withTx(userCtx(auth.userId), async (tx) => {
    const row = await one<{ id: string }>(
      tx,
      `INSERT INTO ad_connections (organization_id, platform, kind, label, external_user_id, token_sealed, token_hint, scopes, token_expires_at, accounts, accounts_at, connected_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, now(), $11)
       ON CONFLICT (organization_id, platform, external_user_id) DO UPDATE SET
         kind = EXCLUDED.kind, label = EXCLUDED.label, token_sealed = EXCLUDED.token_sealed, token_hint = EXCLUDED.token_hint, scopes = EXCLUDED.scopes,
         token_expires_at = EXCLUDED.token_expires_at, accounts = EXCLUDED.accounts, accounts_at = now(), status = 'active', last_error = NULL,
         connected_by = EXCLUDED.connected_by, connected_at = now()
       RETURNING id`,
      [
        auth.organizationId,
        platform,
        kind,
        me.name.slice(0, 300),
        me.id,
        seal(c.secret, tokenContext(auth.organizationId, platform, me.id)),
        hint(c.secret),
        c.scopes,
        c.expiresAt?.toISOString() ?? null,
        JSON.stringify(accounts),
        auth.userId,
      ],
    );
    await adoptAccounts(tx, auth.organizationId, platform, row.id, accounts);
    await audit(tx, userActor(auth), {
      organizationId: auth.organizationId,
      action: "ads.connected",
      entityType: "ad_connection",
      entityId: row.id,
      metadata: { platform, kind, account: me.name, adAccounts: accounts.length },
    });
  });
  const who = `${PLATFORM_INFO[platform].name}: conectado como ${me.name}`;
  return {
    message: accounts.length
      ? `${who}. ${accounts.length === 1 ? "1 conta de anúncios encontrada" : `${accounts.length} contas de anúncios encontradas`}. Ligue cada uma na aba Tráfego do cliente.`
      : `${who}, mas nenhuma conta de anúncios apareceu. ${NO_ACCOUNTS[platform]}`,
  };
}

/** Contas já ligadas a clientes que ficaram sem conexão (ou com uma quebrada) passam para a que funciona. */
async function adoptAccounts(
  tx: Queryable,
  organizationId: string,
  platform: AdPlatform,
  connectionId: string,
  accounts: AdAccountInfo[],
) {
  await tx.query(
    `UPDATE ad_accounts a SET connection_id = $2
     WHERE a.organization_id = $1 AND a.platform = $4 AND a.external_id = ANY($3) AND NOT a.is_demo AND a.connection_id IS DISTINCT FROM $2
       AND NOT EXISTS (SELECT 1 FROM ad_connections c WHERE c.id = a.connection_id AND c.status = 'active')`,
    [organizationId, connectionId, accounts.map((a) => a.id), platform],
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
export async function refreshAdAccounts(
  auth: AuthContext,
  platform: AdPlatform = "meta",
): Promise<{ message: string }> {
  assertCan(auth.role, "ads.connect");
  const connections = await withTx(userCtx(auth.userId), (tx) =>
    many<{ id: string }>(
      tx,
      "SELECT id FROM ad_connections WHERE organization_id = $1 AND platform = $2 AND status = 'active'",
      [auth.organizationId, platform],
    ),
  );
  if (connections.length === 0)
    throw new ConflictError(`Nenhuma conexão ativa com ${PLATFORM_INFO[platform].the}. Conecte primeiro.`);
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
        await adoptAccounts(tx, auth.organizationId, platform, c.id, accounts);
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
  platform: AdPlatform;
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
    many<{ id: string; platform: AdPlatform; account: AdAccountInfo }>(
      tx,
      `SELECT DISTINCT ON (c.platform, acc->>'id') c.id, c.platform, acc AS account
       FROM ad_connections c CROSS JOIN LATERAL jsonb_array_elements(c.accounts) acc
       WHERE c.organization_id = $1 AND c.status = 'active'
         AND NOT EXISTS (SELECT 1 FROM ad_accounts a WHERE a.organization_id = c.organization_id AND a.platform = c.platform AND a.external_id = acc->>'id')
       ORDER BY c.platform, acc->>'id', c.connected_at`,
      [auth.organizationId],
    ),
  );
  return rows
    .map((r) => ({
      platform: r.platform,
      connectionId: r.id,
      externalId: r.account.id,
      name: r.account.name,
      currency: r.account.currency,
      timezone: r.account.timezone,
      business: r.account.business,
    }))
    .sort(
      (a, b) =>
        AD_PLATFORMS.indexOf(a.platform) - AD_PLATFORMS.indexOf(b.platform) || a.name.localeCompare(b.name, "pt-BR"),
    );
}

/** Cliente da API com o token aberto. Uso interno do servidor e do worker. `meta` só existe nas conexões da Meta. */
export async function connectionClient(
  organizationId: string,
  connectionId: string,
): Promise<{ client: AdsReader; meta: MetaAdsClient | null; platform: AdPlatform; label: string; scopes: string[] }> {
  const row = await withTx(systemCtx("ads.token"), (tx) =>
    maybeOne<{
      platform: AdPlatform;
      token_sealed: string;
      external_user_id: string;
      status: string;
      label: string;
      scopes: string[];
      accounts: AdAccountInfo[];
    }>(
      tx,
      "SELECT platform, token_sealed, external_user_id, status, label, scopes, accounts FROM ad_connections WHERE id = $1 AND organization_id = $2",
      [connectionId, organizationId],
    ),
  );
  if (!row || row.status !== "active")
    throw new IntegrationError(
      `A conexão com ${row ? PLATFORM_INFO[row.platform].the : "a plataforma"} precisa ser refeita em Integrações.`,
      false,
      { providerCode: "token_invalid" },
    );
  const { platform } = row;
  const creds = await appCredentials(organizationId, ADS_APP[platform]);
  if (!creds)
    throw new IntegrationNotConfiguredError(
      `As chaves do app ${PLATFORM_INFO[platform].of} foram removidas de Integrações. Salve de novo.`,
    );
  const secret = open(row.token_sealed, tokenContext(organizationId, platform, row.external_user_id));
  const shared = { platform, label: row.label, scopes: row.scopes };
  if (platform === "google") {
    const { accessToken } = await refreshGoogle(
      { clientId: creds.publicId, clientSecret: creds.secret, refreshToken: secret },
      GOOGLE_ADS_RECONNECT,
    );
    const client = new GoogleAdsClient({
      token: accessToken,
      version: env().GOOGLE_ADS_VERSION,
      user: { id: row.external_user_id, name: row.label },
      via: new Map(row.accounts.flatMap((a) => (a.via ? [[a.id, a.via] as const] : []))),
    });
    return { client, meta: null, ...shared };
  }
  if (platform === "tiktok")
    return {
      client: new TikTokAdsClient({ token: secret, appId: creds.publicId, secret: creds.secret }),
      meta: null,
      ...shared,
    };
  const meta = new MetaAdsClient({ token: secret, appSecret: creds.secret, version: env().META_ADS_VERSION });
  return { client: meta, meta, ...shared };
}

export async function markAdsReconnect(organizationId: string, connectionId: string, message: string): Promise<void> {
  await withTx(systemCtx("ads.reconnect"), (tx) =>
    tx.query(
      "UPDATE ad_connections SET status = 'reconnect', last_error = coalesce(last_error, $3) WHERE id = $1 AND organization_id = $2",
      [connectionId, organizationId, message.slice(0, 1000)],
    ),
  );
}

const broken = (state: AdsConnectionState) =>
  AD_PLATFORMS.filter((p) => state.platforms[p].needsReconnect)
    .map((p) => PLATFORM_INFO[p].the)
    .join(" e ");

/** O que falta para ver campanhas, na ordem certa, para as telas vazias. */
export function nextConnectionStep(auth: AuthContext, state: AdsConnectionState): string {
  const admin = can(auth.role, "ads.connect");
  if (!state.connected)
    return admin
      ? state.needsReconnect
        ? `A conexão com ${broken(state)} caiu. Conecte de novo em Integrações.`
        : "Conecte a Meta, o Google Ads ou o TikTok Ads da agência em Integrações."
      : "Peça para a administração conectar uma plataforma de anúncios em Integrações.";
  return "Abra um cliente, aba Tráfego, e ligue a conta de anúncios dele.";
}
