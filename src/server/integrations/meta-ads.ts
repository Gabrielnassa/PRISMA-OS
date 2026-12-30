import crypto from "node:crypto";
import { IntegrationError } from "../errors";
import { form, readJson, socialFetch } from "./social/http";

/**
 * API de Marketing da Meta: contas de anúncios, campanhas, conjuntos,
 * anúncios e números (insights). A única escrita é updateEntity (situação e
 * verba diária), chamada só por ads-actions.ts depois da aprovação. O token vai no cabeçalho, toda
 * chamada leva appsecret_proof (um token vazado sem a chave do app não serve)
 * e as páginas seguintes são pedidas pelo cursor, nunca pela URL que a Meta
 * devolve (ela traz o token). Nenhum token entra em mensagem de erro ou log.
 */

/** Permissão da Meta para mudar campanhas; pedida só quando a administração escolhe. */
export const WRITE_SCOPE = "ads_management";
/** Só leitura. business_management é o que mostra as contas compartilhadas com a empresa. */
export const META_ADS_SCOPES = ["ads_read", "business_management"];

type GraphError = {
  message?: string;
  code?: number;
  error_subcode?: number;
  error_user_msg?: string;
  is_transient?: boolean;
};
type GraphBody = { error?: GraphError };

/** Limite de uso da API: a leitura para e continua depois da espera. */
export class AdsRateLimitError extends IntegrationError {
  constructor(public readonly retryAfterSeconds: number) {
    super("A Meta pediu uma pausa nas consultas. A leitura continua sozinha em alguns minutos.", true, {
      providerCode: "rate_limit",
    });
  }
}

// Conta, app e regras por caso de uso (80000 insights, 80003 públicos, 80004 anúncios, 80014 catálogo).
const RATE_CODES = new Set([4, 17, 32, 613, 80000, 80003, 80004, 80014]);
const TOKEN_CODES = new Set([102, 190, 463, 467]);
const DEFAULT_WAIT_S = 300;
/** Acima deste uso da cota, a leitura faz uma pausa antes de ser bloqueada. */
const PAUSE_AT_PCT = 85;

export interface Usage {
  /** Maior percentual de uso da cota visto na última resposta. */
  pct: number;
  /** Espera informada pela Meta, em segundos (0 = nenhuma). */
  waitSeconds: number;
  /** "development_access"/"standard_access" etc., quando informado. */
  tier: string | null;
}

const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

function parseHeader(headers: Headers, name: string): unknown {
  const raw = headers.get(name);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
}

/** Uso da cota pelos cabeçalhos: por empresa (minutos), por conta (segundos), do app e dos insights. */
export function readUsage(headers: Headers): Usage {
  const u: Usage = { pct: 0, waitSeconds: 0, tier: null };
  const take = (o: Record<string, unknown>, keys: string[]) => {
    for (const k of keys) u.pct = Math.max(u.pct, num(o[k]));
    if (typeof o.ads_api_access_tier === "string") u.tier = o.ads_api_access_tier;
  };
  const business = parseHeader(headers, "x-business-use-case-usage");
  if (business && typeof business === "object") {
    for (const list of Object.values(business as Record<string, unknown>)) {
      for (const item of Array.isArray(list) ? (list as Array<Record<string, unknown>>) : []) {
        take(item, ["call_count", "total_cputime", "total_time"]);
        u.waitSeconds = Math.max(u.waitSeconds, num(item.estimated_time_to_regain_access) * 60);
      }
    }
  }
  const account = parseHeader(headers, "x-ad-account-usage") as Record<string, unknown> | null;
  if (account && typeof account === "object") {
    take(account, ["acc_id_util_pct"]);
    if (num(account.acc_id_util_pct) >= PAUSE_AT_PCT)
      u.waitSeconds = Math.max(u.waitSeconds, num(account.reset_time_duration));
  }
  const insights = parseHeader(headers, "x-fb-ads-insights-throttle") as Record<string, unknown> | null;
  if (insights && typeof insights === "object") take(insights, ["app_id_util_pct", "acc_id_util_pct"]);
  const app = parseHeader(headers, "x-app-usage") as Record<string, unknown> | null;
  if (app && typeof app === "object") take(app, ["call_count", "total_cputime", "total_time"]);
  return u;
}

export function adsError(status: number, e: GraphError, action: string, usage: Usage): IntegrationError {
  const detail = (e.error_user_msg || e.message || "").slice(0, 300);
  const suffix = detail ? ` Mensagem da Meta: ${detail}` : "";
  if (e.code !== undefined && TOKEN_CODES.has(e.code))
    return new IntegrationError(
      "A conexão de anúncios com a Meta expirou ou foi removida. Conecte de novo em Integrações.",
      false,
      { providerCode: "token_invalid" },
    );
  if ((e.code !== undefined && RATE_CODES.has(e.code)) || status === 429)
    return new AdsRateLimitError(Math.max(usage.waitSeconds, DEFAULT_WAIT_S));
  if (e.error_subcode === 1487534 || (e.code === 1 && /reduce the amount of data/i.test(e.message ?? "")))
    return new IntegrationError(`A Meta recusou ao ${action}: dados demais num pedido só.`, true, {
      providerCode: "too_much_data",
    });
  if (e.code === 3 || e.code === 10 || (e.code !== undefined && e.code >= 200 && e.code < 300))
    return new IntegrationError(
      `Sem permissão para ${action}. Confira se o usuário conectado tem acesso à conta de anúncios e se o app tem ads_read; contas de terceiros exigem a revisão do app pela Meta.${suffix}`,
      false,
      { providerCode: "permission" },
    );
  return new IntegrationError(
    `A Meta recusou ao ${action} (HTTP ${status}${e.code ? `, código ${e.code}` : ""}).${suffix}`,
    status >= 500 || e.is_transient === true || e.code === 1 || e.code === 2,
    { providerCode: "meta_error" },
  );
}

export function metaAdsAuthUrl(o: {
  appId: string;
  redirectUri: string;
  state: string;
  version: string;
  write?: boolean;
}): string {
  const p = new URLSearchParams({
    client_id: o.appId,
    redirect_uri: o.redirectUri,
    state: o.state,
    response_type: "code",
    scope: [...META_ADS_SCOPES, ...(o.write ? [WRITE_SCOPE] : [])].join(","),
  });
  return `https://www.facebook.com/${o.version}/dialog/oauth?${p}`;
}

export interface AdAccountInfo {
  /** Número da conta, sem o prefixo act_. */
  id: string;
  name: string;
  currency: string;
  timezone: string;
  /** 1 = ativa (códigos da Meta). */
  status: number;
  business: string | null;
}

export type AdLevel = "campaign" | "adset" | "ad";

export interface EntityInfo {
  id: string;
  parentId: string | null;
  name: string;
  status: string | null;
  effectiveStatus: string | null;
  objective: string | null;
  optimizationGoal: string | null;
  customEvent: string | null;
  /** Na menor unidade da moeda, como a API devolve. */
  dailyBudget: string | null;
  lifetimeBudget: string | null;
  startsAt: string | null;
  endsAt: string | null;
  learningStage: string | null;
  learningResults: number | null;
  thumbnailUrl: string | null;
  creativeTitle: string | null;
  creativeBody: string | null;
}

/** Como uma campanha, conjunto ou anúncio está na Meta agora. */
export interface EntityState {
  accountId: string | null;
  status: string;
  effectiveStatus: string | null;
  dailyBudget: string | null;
}

export interface InsightRow {
  entityId: string;
  /** Nome e pai que vieram na linha: cobrem campanhas arquivadas, fora da listagem. */
  name: string;
  parentId: string | null;
  /** Só no nível de campanha. */
  objective: string | null;
  since: string;
  until: string;
  spend: number;
  impressions: number;
  reach: number;
  frequency: number;
  clicks: number;
  linkClicks: number;
  video3s: number;
  thruplays: number;
  actions: Record<string, number>;
  values: Record<string, number>;
}

export interface Page<T> {
  rows: T[];
  /** Cursor da próxima página; nulo quando acabou. */
  after: string | null;
}

type Paged<T> = { data?: T[]; paging?: { cursors?: { after?: string }; next?: string } };
type ActionStat = { action_type?: string; value?: string };
type RawInsight = Record<string, unknown> & {
  date_start?: string;
  date_stop?: string;
  actions?: ActionStat[];
  action_values?: ActionStat[];
  video_thruplay_watched_actions?: ActionStat[];
};

const text = (v: unknown): string | null => (typeof v === "string" && v !== "" ? v : null);
const count = (v: unknown): number => Math.max(0, Math.round(num(v)));

function actionMap(list: ActionStat[] | undefined): Record<string, number> {
  const out: Record<string, number> = {};
  for (const a of Array.isArray(list) ? list : []) if (a.action_type) out[a.action_type] = num(a.value);
  return out;
}

const PARENT: Record<AdLevel, "campaign" | "adset" | null> = { campaign: null, adset: "campaign", ad: "adset" };
const EDGE: Record<AdLevel, string> = { campaign: "campaigns", adset: "adsets", ad: "ads" };
const FIELDS: Record<AdLevel, string> = {
  campaign: "id,name,status,effective_status,objective,daily_budget,lifetime_budget,start_time,stop_time",
  adset:
    "id,name,campaign_id,status,effective_status,optimization_goal,promoted_object,daily_budget,lifetime_budget,start_time,end_time,learning_stage_info",
  ad: "id,name,adset_id,status,effective_status,creative.thumbnail_width(160).thumbnail_height(160){thumbnail_url,title,body}",
};

function insightFields(level: AdLevel): string {
  const parent = PARENT[level];
  return [
    `${level}_id`,
    `${level}_name`,
    ...(parent ? [`${parent}_id`] : ["objective"]),
    "spend",
    "impressions",
    "reach",
    "frequency",
    "clicks",
    "inline_link_clicks",
    "actions",
    "action_values",
    "video_thruplay_watched_actions",
  ].join(",");
}

function mapInsight(level: AdLevel, r: RawInsight): InsightRow | null {
  const id = text(r[`${level}_id`]);
  if (!id || !r.date_start || !r.date_stop) return null;
  const parent = PARENT[level];
  const actions = actionMap(r.actions);
  return {
    entityId: id,
    name: text(r[`${level}_name`]) ?? id,
    parentId: parent ? text(r[`${parent}_id`]) : null,
    objective: text(r.objective),
    since: r.date_start,
    until: r.date_stop,
    spend: Math.max(0, num(r.spend)),
    impressions: count(r.impressions),
    reach: count(r.reach),
    frequency: Math.max(0, num(r.frequency)),
    clicks: count(r.clicks),
    linkClicks: count(r.inline_link_clicks),
    video3s: count(actions.video_view),
    thruplays: count((r.video_thruplay_watched_actions ?? []).reduce((s, a) => s + num(a.value), 0)),
    actions,
    values: actionMap(r.action_values),
  };
}

export interface DateRange {
  since: string;
  until: string;
}

export class MetaAdsClient {
  /** Uso da cota na última resposta. */
  usage: Usage = { pct: 0, waitSeconds: 0, tier: null };

  constructor(private readonly o: { token: string; appSecret: string; version: string }) {}

  /** Espera sugerida antes da próxima chamada (0 = pode seguir). */
  pauseSeconds(): number {
    if (this.usage.pct < PAUSE_AT_PCT) return 0;
    return Math.max(this.usage.waitSeconds, DEFAULT_WAIT_S);
  }

  private async call<T>(
    path: string,
    params: Record<string, string | number | boolean | undefined>,
    action: string,
    method: "GET" | "POST" = "GET",
  ): Promise<T> {
    const { token, appSecret, version } = this.o;
    const proof = crypto.createHmac("sha256", appSecret).update(token).digest("hex");
    const query = form({ ...params, appsecret_proof: proof });
    const url = `https://graph.facebook.com/${version}/${path}`;
    const headers = { Authorization: `Bearer ${token}` };
    const res =
      method === "GET"
        ? await socialFetch(`${url}?${query}`, { headers, network: "a Meta", timeoutMs: 90_000 })
        : await socialFetch(url, { method, headers, body: query, network: "a Meta", timeoutMs: 90_000 });
    this.usage = readUsage(res.headers);
    const body = await readJson<T & GraphBody>(res);
    if (!res.ok || body.error) throw adsError(res.status, body.error ?? {}, action, this.usage);
    return body;
  }

  private async page<R, T>(
    path: string,
    params: Record<string, string | number | boolean | undefined>,
    action: string,
    after: string | null,
    map: (r: R) => T | null,
  ): Promise<Page<T>> {
    const body = await this.call<Paged<R>>(path, { ...params, after: after ?? undefined }, action);
    const next = body.paging?.next ? (body.paging.cursors?.after ?? null) : null;
    return {
      rows: (body.data ?? []).map(map).filter((r): r is Awaited<T> & T => r !== null) as T[],
      // Um cursor repetido seria uma volta sem fim.
      after: next !== after ? next : null,
    };
  }

  /** Quem é o dono do token. */
  async me(): Promise<{ id: string; name: string }> {
    const r = await this.call<{ id: string; name?: string }>("me", { fields: "id,name" }, "identificar o usuário");
    return { id: r.id, name: r.name ?? r.id };
  }

  /** Contas que o usuário acessa e as da empresa (próprias e compartilhadas por clientes). */
  async adAccounts(): Promise<AdAccountInfo[]> {
    type Raw = {
      account_id?: string;
      name?: string;
      currency?: string;
      timezone_name?: string;
      account_status?: number;
      business?: { name?: string };
    };
    const found = new Map<string, AdAccountInfo>();
    const collect = async (path: string) => {
      let after: string | null = null;
      for (let i = 0; i < 20; i++) {
        const p: Page<AdAccountInfo> = await this.page<Raw, AdAccountInfo>(
          path,
          { fields: "account_id,name,currency,timezone_name,account_status,business{name}", limit: 100 },
          "listar as contas de anúncios",
          after,
          (r) =>
            r.account_id && r.currency
              ? {
                  id: r.account_id,
                  name: r.name || r.account_id,
                  currency: r.currency,
                  timezone: r.timezone_name || "America/Sao_Paulo",
                  status: num(r.account_status),
                  business: r.business?.name ?? null,
                }
              : null,
        );
        for (const a of p.rows) if (!found.has(a.id)) found.set(a.id, a);
        after = p.after;
        if (!after) break;
      }
    };
    await collect("me/adaccounts");
    // As contas da empresa são um complemento: sem business_management, valem as do próprio usuário.
    const optional = async <T>(fn: () => Promise<T>, fallback: T): Promise<T> => {
      try {
        return await fn();
      } catch (err) {
        if (err instanceof IntegrationError && (err.code === "permission" || err.code === "meta_error"))
          return fallback;
        throw err;
      }
    };
    const businesses = await optional(
      async () =>
        (
          await this.page<{ id: string }, string>(
            "me/businesses",
            { fields: "id", limit: 25 },
            "listar as empresas",
            null,
            (b) => b.id,
          )
        ).rows,
      [],
    );
    for (const id of businesses) {
      if (!/^\d+$/.test(id)) continue;
      await optional(() => collect(`${id}/client_ad_accounts`), undefined);
      await optional(() => collect(`${id}/owned_ad_accounts`), undefined);
    }
    return [...found.values()].sort((a, b) => a.name.localeCompare(b.name, "pt-BR"));
  }

  async entityState(id: string, level: AdLevel): Promise<EntityState> {
    const r = await this.call<Record<string, unknown>>(
      id,
      { fields: `account_id,status,effective_status${level === "ad" ? "" : ",daily_budget"}` },
      "conferir a campanha",
    );
    return {
      accountId: text(r.account_id),
      status: text(r.status) ?? "",
      effectiveStatus: text(r.effective_status),
      dailyBudget: text(r.daily_budget),
    };
  }

  /** Muda a situação ou a verba diária (na menor unidade da moeda). */
  async updateEntity(id: string, change: { status: "ACTIVE" | "PAUSED" } | { daily_budget: number }): Promise<void> {
    await this.call(id, change, "mudar a campanha", "POST");
  }

  async entities(accountId: string, level: AdLevel, after: string | null, limit = 200): Promise<Page<EntityInfo>> {
    type Raw = Record<string, unknown> & {
      promoted_object?: { custom_event_type?: string };
      learning_stage_info?: { status?: string; conversions?: number };
      creative?: { thumbnail_url?: string; title?: string; body?: string };
    };
    const parent = PARENT[level];
    return this.page<Raw, EntityInfo>(
      `act_${accountId}/${EDGE[level]}`,
      { fields: FIELDS[level], limit },
      "listar as campanhas",
      after,
      (r) => {
        const id = text(r.id);
        if (!id) return null;
        return {
          id,
          parentId: parent ? text(r[`${parent}_id`]) : null,
          name: text(r.name) ?? id,
          status: text(r.status),
          effectiveStatus: text(r.effective_status),
          objective: text(r.objective),
          optimizationGoal: text(r.optimization_goal),
          customEvent: text(r.promoted_object?.custom_event_type),
          dailyBudget: text(r.daily_budget),
          lifetimeBudget: text(r.lifetime_budget),
          startsAt: text(r.start_time),
          endsAt: text(r.stop_time ?? r.end_time),
          learningStage: text(r.learning_stage_info?.status),
          learningResults: r.learning_stage_info?.conversions ?? null,
          thumbnailUrl: /^https:\/\//.test(r.creative?.thumbnail_url ?? "") ? r.creative!.thumbnail_url! : null,
          creativeTitle: text(r.creative?.title),
          creativeBody: text(r.creative?.body),
        };
      },
    );
  }

  private insightParams(level: AdLevel, range: DateRange) {
    return {
      level,
      fields: insightFields(level),
      time_range: JSON.stringify(range),
      time_increment: 1,
      use_unified_attribution_setting: true,
      limit: 500,
    };
  }

  /** Números por dia, para períodos curtos. */
  async dailyInsights(
    accountId: string,
    level: AdLevel,
    range: DateRange,
    after: string | null,
  ): Promise<Page<InsightRow>> {
    return this.page<RawInsight, InsightRow>(
      `act_${accountId}/insights`,
      this.insightParams(level, range),
      "ler os números",
      after,
      (r) => mapInsight(level, r),
    );
  }

  /**
   * Alcance de períodos inteiros (sem dividir por dia): pessoas únicas não se
   * somam, então cada período é uma linha própria.
   */
  async reachByRange(
    accountId: string,
    level: AdLevel,
    ranges: DateRange[],
    after: string | null,
  ): Promise<Page<InsightRow>> {
    return this.page<RawInsight, InsightRow>(
      `act_${accountId}/insights`,
      { level, fields: `${level}_id,${level}_name,reach`, time_ranges: JSON.stringify(ranges), limit: 500 },
      "ler o alcance",
      after,
      (r) => mapInsight(level, r),
    );
  }

  /** Pede um relatório assíncrono (períodos longos) e devolve o número dele. */
  async startReport(accountId: string, level: AdLevel, range: DateRange): Promise<string> {
    const { limit: _limit, ...params } = this.insightParams(level, range);
    const r = await this.call<{ report_run_id?: string }>(
      `act_${accountId}/insights`,
      params,
      "pedir o relatório",
      "POST",
    );
    if (!r.report_run_id || !/^\d+$/.test(r.report_run_id))
      throw new IntegrationError("A Meta não devolveu o número do relatório.", true, { providerCode: "meta_error" });
    return r.report_run_id;
  }

  async reportStatus(reportId: string): Promise<"running" | "done" | "failed"> {
    const r = await this.call<{ async_status?: string; async_percent_completion?: number }>(
      reportId,
      { fields: "async_status,async_percent_completion" },
      "acompanhar o relatório",
    );
    if (r.async_status === "Job Completed" && num(r.async_percent_completion) >= 100) return "done";
    return r.async_status === "Job Failed" || r.async_status === "Job Skipped" ? "failed" : "running";
  }

  async reportRows(reportId: string, level: AdLevel, after: string | null): Promise<Page<InsightRow>> {
    return this.page<RawInsight, InsightRow>(`${reportId}/insights`, { limit: 500 }, "ler o relatório", after, (r) =>
      mapInsight(level, r),
    );
  }
}

export interface TokenInfo {
  valid: boolean;
  appId: string;
  userId: string;
  type: string;
  scopes: string[];
  /** Nulo quando o token não expira. */
  expiresAt: Date | null;
}

/** Confere um token com as chaves do próprio app: validade, permissões e de qual app ele é. */
export async function inspectToken(o: {
  token: string;
  appId: string;
  appSecret: string;
  version: string;
}): Promise<TokenInfo> {
  const appToken = `${o.appId}|${o.appSecret}`;
  const proof = crypto.createHmac("sha256", o.appSecret).update(appToken).digest("hex");
  const res = await socialFetch(
    `https://graph.facebook.com/${o.version}/debug_token?${form({ input_token: o.token, appsecret_proof: proof })}`,
    { headers: { Authorization: `Bearer ${appToken}` }, network: "a Meta" },
  );
  const body = await readJson<
    {
      data?: {
        app_id?: string;
        user_id?: string;
        type?: string;
        is_valid?: boolean;
        scopes?: string[];
        expires_at?: number;
      };
    } & GraphBody
  >(res);
  if (!res.ok || body.error) {
    // Aqui um 190 fala das chaves do app, não de uma conexão expirada.
    if (body.error?.code === 190 || body.error?.code === 101)
      throw new IntegrationError(
        "A Meta recusou as chaves do app. Confira o ID e a chave secreta do app em Integrações.",
        false,
        { providerCode: "app_keys" },
      );
    throw adsError(res.status, body.error ?? {}, "conferir o token", readUsage(res.headers));
  }
  const d = body.data ?? {};
  return {
    valid: d.is_valid === true,
    appId: String(d.app_id ?? ""),
    userId: String(d.user_id ?? ""),
    type: String(d.type ?? ""),
    scopes: Array.isArray(d.scopes) ? d.scopes.map(String) : [],
    expiresAt: d.expires_at ? new Date(d.expires_at * 1000) : null,
  };
}
