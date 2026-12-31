import { TIKTOK_RESULT } from "@/lib/ads/results";
import { IntegrationError } from "../errors";
import {
  AdsRateLimitError,
  toCount,
  toNumber,
  toText,
  type AdAccountInfo,
  type AdLevel,
  type AdsReader,
  type DateRange,
  type EntityInfo,
  type InsightRow,
  type Page,
} from "./ads-reader";
import { readJson, socialFetch } from "./social/http";

/**
 * API do TikTok for Business (v1.3), só leitura. O app é outro, diferente do
 * que publica vídeos: sai em business-api.tiktok.com. O acesso não vence, mas
 * a pessoa pode removê-lo no TikTok a qualquer momento. O resultado de cada
 * chamada vem no campo `code` (0 = certo), não no status HTTP.
 */

const API = "https://business-api.tiktok.com/open_api/v1.3";
export const TIKTOK_ADS_RECONNECT =
  "A conexão com o TikTok Ads expirou ou foi removida. Conecte de novo em Integrações.";
/** O limite por minuto pede cinco minutos de espera. */
const RATE_WAIT_S = 300;
const PAGE = 1000;
const INFO_CHUNK = 50;

const RATE_CODES = new Set([40016, 40100, 40132, 40133]);
const TOKEN_CODES = new Set([40102, 40104, 40105]);
const APP_CODES = new Set([40101, 40113]);
const PERMISSION_CODES = new Set([40001, 40118, 40119, 40124, 40125]);

type Envelope<T> = { code?: number; message?: string; data?: T };

export function tiktokAdsError(status: number, body: Envelope<unknown>, action: string): IntegrationError {
  const code = body.code;
  const detail = (body.message ?? "").slice(0, 300);
  const suffix = detail ? ` Mensagem do TikTok: ${detail}` : "";
  if (status === 429 || (code !== undefined && RATE_CODES.has(code)))
    return new AdsRateLimitError(RATE_WAIT_S, "tiktok");
  if (code !== undefined && TOKEN_CODES.has(code))
    return new IntegrationError(TIKTOK_ADS_RECONNECT, false, { providerCode: "token_invalid" });
  if (code === 40110)
    return new IntegrationError("O login do TikTok venceu ou já foi usado. Comece a conexão de novo.", false, {
      providerCode: "code_invalid",
    });
  if (code !== undefined && APP_CODES.has(code))
    return new IntegrationError(
      `O TikTok recusou as chaves do app. Confira o ID e a chave secreta do app do TikTok for Business em Integrações.${suffix}`,
      false,
      { providerCode: "app_keys" },
    );
  if (code !== undefined && PERMISSION_CODES.has(code))
    return new IntegrationError(
      `Sem permissão para ${action}. Confira se o app tem as permissões de leitura de anúncios e relatórios e se a conta foi liberada no login.${suffix}`,
      false,
      { providerCode: "permission" },
    );
  return new IntegrationError(
    `O TikTok recusou ao ${action} (HTTP ${status}${code ? `, código ${code}` : ""}).${suffix}`,
    status >= 500 || (code !== undefined && code >= 50000),
    { providerCode: "tiktok_ads_error" },
  );
}

export function tiktokAdsAuthUrl(o: { appId: string; redirectUri: string; state: string }): string {
  const p = new URLSearchParams({ app_id: o.appId, state: o.state, redirect_uri: o.redirectUri });
  return `https://business-api.tiktok.com/portal/auth?${p}`;
}

async function call<T>(
  path: string,
  action: string,
  init: { token?: string; params?: Record<string, unknown>; body?: unknown },
): Promise<T> {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(init.params ?? {}))
    if (v !== undefined && v !== null) q.set(k, typeof v === "string" ? v : JSON.stringify(v));
  const res = await socialFetch(`${API}${path}${q.size ? `?${q}` : ""}`, {
    method: init.body ? "POST" : "GET",
    headers: {
      ...(init.token ? { "Access-Token": init.token } : {}),
      ...(init.body ? { "Content-Type": "application/json" } : {}),
    },
    body: init.body ? JSON.stringify(init.body) : undefined,
    network: "o TikTok",
    timeoutMs: 90_000,
  });
  const body = await readJson<Envelope<T>>(res);
  if (!res.ok || body.code !== 0) throw tiktokAdsError(res.status, body, action);
  return (body.data ?? {}) as T;
}

/** Troca o código do login (uso único, vale uma hora) pelo acesso, que não vence. */
export async function exchangeTikTokAdsCode(o: {
  appId: string;
  secret: string;
  code: string;
}): Promise<{ token: string; scopes: string[] }> {
  const r = await call<{ access_token?: string; scope?: Array<number | string> }>(
    "/oauth2/access_token/",
    "concluir o login",
    { body: { app_id: o.appId, secret: o.secret, auth_code: o.code } },
  );
  if (!r.access_token)
    throw new IntegrationError("O TikTok não devolveu o acesso. Conecte de novo.", false, {
      providerCode: "tiktok_ads_error",
    });
  return { token: r.access_token, scopes: (r.scope ?? []).map(String) };
}

const ACTIVE = /(_DELIVERY_OK|_REVIEW_PARTIALLY_APPROVED|CAMPAIGN_STATUS_ENABLE)$/;
/** Situação do TikTok nos nomes que o PRISMA já usa. */
export function tiktokDelivery(level: AdLevel, operation: string | null, secondary: string | null): string | null {
  const own = operation === "DISABLE" ? "PAUSED" : operation === "ENABLE" ? "ACTIVE" : operation;
  if (operation === "FROZEN") return "ENDED";
  if (!secondary) return own;
  if (/_CAMPAIGN_DISABLE$/.test(secondary)) return "CAMPAIGN_PAUSED";
  if (level === "ad" && /_ADGROUP_DISABLE$/.test(secondary)) return "ADSET_PAUSED";
  if (/_DISABLE$/.test(secondary) || operation === "DISABLE") return "PAUSED";
  if (/(AUDIT_DENY|DISAPPROVED)$/.test(secondary)) return "DISAPPROVED";
  if (ACTIVE.test(secondary)) return "ACTIVE";
  if (/(_AUDIT|_REAUDIT|_CREATE|_PRE_ONLINE|_IN_REVIEW)$/.test(secondary)) return "PENDING_REVIEW";
  if (/NOT_START$/.test(secondary)) return "SCHEDULED";
  if (/(_DONE|_FROZEN)$/.test(secondary)) return "ENDED";
  if (/BALANCE/.test(secondary)) return "PENDING_BILLING_INFO";
  if (/_EXCEED$/.test(secondary)) return "BUDGET_REACHED";
  return "WITH_ISSUES";
}

const LEVEL: Record<AdLevel, { path: string; id: string; name: string; parent: string | null; data: string }> = {
  campaign: {
    path: "/campaign/get/",
    id: "campaign_id",
    name: "campaign_name",
    parent: null,
    data: "AUCTION_CAMPAIGN",
  },
  adset: {
    path: "/adgroup/get/",
    id: "adgroup_id",
    name: "adgroup_name",
    parent: "campaign_id",
    data: "AUCTION_ADGROUP",
  },
  ad: { path: "/ad/get/", id: "ad_id", name: "ad_name", parent: "adgroup_id", data: "AUCTION_AD" },
};
const FIELDS: Record<AdLevel, string[]> = {
  campaign: [
    "campaign_id",
    "campaign_name",
    "operation_status",
    "secondary_status",
    "objective_type",
    "budget",
    "budget_mode",
  ],
  adset: [
    "adgroup_id",
    "adgroup_name",
    "campaign_id",
    "operation_status",
    "secondary_status",
    "optimization_goal",
    "optimization_event",
    "budget",
    "budget_mode",
    "schedule_start_time",
    "schedule_end_time",
  ],
  ad: ["ad_id", "ad_name", "adgroup_id", "operation_status", "secondary_status", "ad_text", "ad_texts", "display_name"],
};
const DAILY = new Set(["BUDGET_MODE_DAY", "BUDGET_MODE_DYNAMIC_DAILY_BUDGET"]);
const METRICS = [
  "spend",
  "impressions",
  "reach",
  "frequency",
  "clicks",
  "engagements",
  "result",
  "conversion",
  "engaged_view",
  "total_landing_page_view",
  "total_complete_payment_rate",
  "total_purchase_value",
  "total_onsite_shopping_value",
];
/** Valores que somam uma venda cada: no site, no app e na loja do TikTok. */
const VALUES = ["total_complete_payment_rate", "total_purchase_value", "total_onsite_shopping_value"];

/** Horários do TikTok vêm em UTC, "AAAA-MM-DD hh:mm:ss"; "sem fim" é dez anos à frente. */
const time = (v: unknown): string | null => {
  const t = toText(v);
  if (!t || !/^\d{4}-\d{2}-\d{2} /.test(t)) return null;
  return Number(t.slice(0, 4)) > new Date().getUTCFullYear() + 5 ? null : `${t.replace(" ", "T")}Z`;
};

type PageInfo = { page?: number; total_page?: number };

export class TikTokAdsClient implements AdsReader {
  readonly directDays = 30;
  readonly budgetsInUnits = true;

  constructor(private readonly o: { token: string; appId: string; secret: string }) {}

  pauseSeconds(): number {
    return 0;
  }

  private get<T>(path: string, action: string, params: Record<string, unknown>): Promise<T> {
    return call<T>(path, action, { token: this.o.token, params });
  }

  async me(): Promise<{ id: string; name: string }> {
    const r = await this.get<{ core_user_id?: string; display_name?: string }>(
      "/user/info/",
      "identificar quem entrou",
      {},
    );
    if (!r.core_user_id)
      throw new IntegrationError("O TikTok não informou quem entrou. Conecte de novo.", false, {
        providerCode: "tiktok_ads_error",
      });
    return { id: String(r.core_user_id), name: r.display_name || String(r.core_user_id) };
  }

  async adAccounts(): Promise<AdAccountInfo[]> {
    const { list } = await this.get<{ list?: Array<{ advertiser_id?: string; advertiser_name?: string }> }>(
      "/oauth2/advertiser/get/",
      "listar as contas de anúncios",
      { app_id: this.o.appId, secret: this.o.secret },
    );
    const ids = (list ?? []).map((a) => String(a.advertiser_id ?? "")).filter((x) => /^\d+$/.test(x));
    const out: AdAccountInfo[] = [];
    for (let i = 0; i < ids.length; i += INFO_CHUNK) {
      const info = await this.get<{ list?: Array<Record<string, unknown>> }>(
        "/advertiser/info/",
        "ler as contas de anúncios",
        {
          advertiser_ids: ids.slice(i, i + INFO_CHUNK),
          fields: ["advertiser_id", "name", "currency", "timezone", "display_timezone", "status", "company"],
        },
      );
      for (const a of info.list ?? []) {
        const id = String(a.advertiser_id ?? "");
        const currency = toText(a.currency);
        if (!id || !currency) continue;
        out.push({
          id,
          name: toText(a.name) ?? id,
          currency,
          timezone: toText(a.display_timezone) ?? toText(a.timezone) ?? "America/Sao_Paulo",
          status: a.status === "STATUS_ENABLE" ? 1 : 0,
          business: toText(a.company),
        });
      }
    }
    return out.sort((a, b) => a.name.localeCompare(b.name, "pt-BR"));
  }

  async entities(accountId: string, level: AdLevel, after: string | null, limit = 200): Promise<Page<EntityInfo>> {
    const l = LEVEL[level];
    const page = Number(after) || 1;
    const r = await this.get<{ list?: Array<Record<string, unknown>>; page_info?: PageInfo }>(
      l.path,
      "listar as campanhas",
      { advertiser_id: accountId, fields: FIELDS[level], page, page_size: limit },
    );
    return {
      after: page < (r.page_info?.total_page ?? 1) ? String(page + 1) : null,
      rows: (r.list ?? []).flatMap((e): EntityInfo[] => {
        const id = e[l.id] ? String(e[l.id]) : null;
        if (!id) return [];
        const budget = toNumber(e.budget) > 0 ? String(toNumber(e.budget)) : null;
        const operation = toText(e.operation_status);
        return [
          {
            id,
            parentId: l.parent && e[l.parent] ? String(e[l.parent]) : null,
            name: toText(e[l.name]) ?? id,
            status: operation,
            effectiveStatus: tiktokDelivery(level, operation, toText(e.secondary_status)),
            objective: level === "campaign" ? toText(e.objective_type) : null,
            optimizationGoal: toText(e.optimization_goal),
            customEvent: toText(e.optimization_event),
            dailyBudget: DAILY.has(String(e.budget_mode)) ? budget : null,
            lifetimeBudget: e.budget_mode === "BUDGET_MODE_TOTAL" ? budget : null,
            startsAt: time(e.schedule_start_time),
            endsAt: time(e.schedule_end_time),
            learningStage: null,
            learningResults: null,
            thumbnailUrl: null,
            creativeTitle: toText(e.display_name),
            creativeBody: toText(e.ad_text) ?? (Array.isArray(e.ad_texts) ? toText(e.ad_texts[0]) : null),
          },
        ];
      }),
    };
  }

  private async report(
    accountId: string,
    level: AdLevel,
    range: DateRange,
    page: number,
    daily: boolean,
  ): Promise<{ rows: InsightRow[]; more: boolean }> {
    const l = LEVEL[level];
    const r = await this.get<{
      list?: Array<{ dimensions?: Record<string, unknown>; metrics?: Record<string, unknown> }>;
      page_info?: PageInfo;
    }>("/report/integrated/get/", daily ? "ler os números" : "ler o alcance", {
      advertiser_id: accountId,
      report_type: "BASIC",
      service_type: "AUCTION",
      data_level: l.data,
      dimensions: [l.id, ...(daily ? ["stat_time_day"] : [])],
      metrics: daily ? [l.name, ...(l.parent ? [l.parent] : []), ...METRICS] : [l.name, "reach"],
      start_date: range.since,
      end_date: range.until,
      // Sem isto, campanhas excluídas somem dos números já gastos.
      filtering: [
        {
          field_name: level === "campaign" ? "campaign_status" : level === "adset" ? "adgroup_status" : "ad_status",
          filter_type: "IN",
          filter_value: JSON.stringify(["STATUS_ALL"]),
        },
      ],
      page,
      page_size: PAGE,
    });
    const rows = (r.list ?? []).flatMap(({ dimensions: d = {}, metrics: m = {} }): InsightRow[] => {
      const id = d[l.id] ? String(d[l.id]) : null;
      const date = daily ? (toText(d.stat_time_day)?.slice(0, 10) ?? null) : range.since;
      if (!id || !date) return [];
      const clicks = toCount(m.clicks);
      return [
        {
          entityId: id,
          name: toText(m[l.name]) ?? id,
          parentId: l.parent && m[l.parent] ? String(m[l.parent]) : null,
          objective: null,
          since: date,
          until: daily ? date : range.until,
          spend: Math.max(0, toNumber(m.spend)),
          impressions: toCount(m.impressions),
          reach: toCount(m.reach),
          frequency: Math.max(0, toNumber(m.frequency)),
          clicks: Math.max(clicks, toCount(m.engagements)),
          linkClicks: clicks,
          video3s: 0,
          thruplays: toCount(m.engaged_view),
          actions: daily
            ? {
                [TIKTOK_RESULT]: Math.max(0, toNumber(m.result)),
                conversion: Math.max(0, toNumber(m.conversion)),
                landing_page_view: Math.max(0, toNumber(m.total_landing_page_view)),
              }
            : {},
          values: daily ? { purchase: VALUES.reduce((s, k) => s + Math.max(0, toNumber(m[k])), 0) } : {},
        },
      ];
    });
    return { rows, more: page < (r.page_info?.total_page ?? 1) };
  }

  async dailyInsights(
    accountId: string,
    level: AdLevel,
    range: DateRange,
    after: string | null,
  ): Promise<Page<InsightRow>> {
    const page = Number(after) || 1;
    const { rows, more } = await this.report(accountId, level, range, page, true);
    return { rows, after: more ? String(page + 1) : null };
  }

  /** Um período por vez: o cursor guarda qual é o período e a página dele. */
  async reachByRange(
    accountId: string,
    level: AdLevel,
    ranges: DateRange[],
    after: string | null,
  ): Promise<Page<InsightRow>> {
    const [index = 0, page = 1] = (after ?? "0:1").split(":").map(Number);
    const range = ranges[index];
    if (!range) return { rows: [], after: null };
    const { rows, more } = await this.report(accountId, level, range, page, false);
    const next = more ? `${index}:${page + 1}` : index + 1 < ranges.length ? `${index + 1}:1` : null;
    return { rows, after: next };
  }
}
