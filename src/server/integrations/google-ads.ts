import { ALL_CONVERSIONS, type ResultType } from "@/lib/ads/results";
import { addDays } from "@/lib/ads/dates";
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
  type SearchTermRow,
} from "./ads-reader";
import { readJson, socialFetch } from "./social/http";

/**
 * Google Ads API (REST), só leitura. O acesso é do projeto do Google Cloud: a
 * API precisa estar ativada nele e o nível de acesso sai no próprio console
 * (os antigos tokens de desenvolvedor deixaram de existir em setembro de 2026).
 * Tudo é lido com consultas GAQL em googleAds:search.
 */

export const GOOGLE_ADS_SCOPE = "https://www.googleapis.com/auth/adwords";
export const GOOGLE_ADS_SCOPES = ["openid", "email", GOOGLE_ADS_SCOPE];

const HOST = "https://googleads.googleapis.com";
/** Páginas têm 10 mil linhas; acima disto, o período é dividido. */
const MAX_PAGES = 15;
const DEFAULT_WAIT_S = 300;
const TERM_LIMIT = 3000;

type GoogleAdsErrorBody = {
  error?: {
    code?: number;
    message?: string;
    status?: string;
    details?: Array<{
      reason?: string;
      errors?: Array<{
        errorCode?: Record<string, string>;
        message?: string;
        details?: { quotaErrorDetails?: { retryDelay?: string } };
      }>;
    }>;
  };
};

export function googleAdsError(status: number, body: GoogleAdsErrorBody, action: string): IntegrationError {
  const e = body.error ?? {};
  const failure = e.details?.flatMap((d) => d.errors ?? [])[0];
  const code = Object.values(failure?.errorCode ?? {})[0] ?? e.details?.find((d) => d.reason)?.reason ?? "";
  const detail = (failure?.message ?? e.message ?? "").slice(0, 300);
  const suffix = detail ? ` Mensagem do Google: ${detail}` : "";
  if (status === 429 || code === "RESOURCE_EXHAUSTED" || code === "RESOURCE_TEMPORARILY_EXHAUSTED") {
    const delay = failure?.details?.quotaErrorDetails?.retryDelay;
    return new AdsRateLimitError(Math.max(delay ? Math.ceil(parseFloat(delay)) || 0 : 0, DEFAULT_WAIT_S), "google");
  }
  if (status === 401) return new IntegrationError(GOOGLE_ADS_RECONNECT, false, { providerCode: "token_invalid" });
  if (code === "SERVICE_DISABLED" || code === "accessNotConfigured")
    return new IntegrationError(
      "A Google Ads API não está ativada no projeto do Google Cloud. Ative em APIs e serviços, Biblioteca, e tente de novo em alguns minutos.",
      false,
      { providerCode: "api_disabled" },
    );
  if (code.startsWith("DEVELOPER_TOKEN") || code === "PROJECT_DISABLED" || code === "CLOUD_PROJECT_NOT_APPROVED")
    return new IntegrationError(
      `O projeto do Google Cloud ainda não pode ler contas reais. Peça o acesso na página da Google Ads API do Console.${suffix}`,
      false,
      { providerCode: "access_level" },
    );
  if (status === 403)
    return new IntegrationError(
      `Sem permissão para ${action}. Confira se a conta Google conectada acessa a conta de anúncios e se ela está ativa.${suffix}`,
      false,
      { providerCode: "permission" },
    );
  return new IntegrationError(
    `O Google recusou ao ${action} (HTTP ${status}${code ? `, ${code}` : ""}).${suffix}`,
    status >= 500,
    { providerCode: "google_ads_error" },
  );
}

export const GOOGLE_ADS_RECONNECT =
  "A conexão com o Google Ads expirou ou foi removida. Conecte de novo em Integrações.";

type Row = {
  customerClient?: Record<string, unknown>;
  campaign?: Record<string, unknown>;
  campaignBudget?: Record<string, unknown>;
  adGroup?: Record<string, unknown>;
  adGroupAd?: Record<string, unknown> & { ad?: Record<string, unknown> };
  searchTermView?: Record<string, unknown>;
  metrics?: Record<string, unknown>;
  segments?: Record<string, unknown>;
};

const micros = (v: unknown) => Math.round(toNumber(v) / 10_000) / 100;
const share = (v: unknown): number | null => {
  if (v === undefined || v === null) return null;
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : null;
};
const id = (v: unknown): string | null => (v === undefined || v === null || v === "" ? null : String(v));
const list = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : []);

// ---------------------------------------------------------------------------
// Conversões: o Google separa por categoria; aqui elas viram os tipos do PRISMA
// ---------------------------------------------------------------------------

type Kind = "purchase" | "lead" | "registration" | "app_install" | "conversion";
const KIND: Record<string, Kind> = {
  PURCHASE: "purchase",
  STORE_SALE: "purchase",
  SUBSCRIBE_PAID: "purchase",
  SUBMIT_LEAD_FORM: "lead",
  PHONE_CALL_LEAD: "lead",
  MESSAGE_LEAD: "lead",
  IMPORTED_LEAD: "lead",
  QUALIFIED_LEAD: "lead",
  CONVERTED_LEAD: "lead",
  REQUEST_QUOTE: "lead",
  BOOK_APPOINTMENT: "lead",
  CONTACT: "lead",
  SIGNUP: "registration",
  DOWNLOAD: "app_install",
};
const kindOf = (category: unknown): Kind => KIND[String(category)] ?? "conversion";
/** Nome da ação que countResults procura em cada tipo. */
const KIND_ACTION: Record<Kind, string> = {
  purchase: "purchase",
  lead: "lead",
  registration: "complete_registration",
  app_install: "app_install",
  conversion: "other_conversion",
};

const VIEW_BIDDING = new Set(["MANUAL_CPV", "TARGET_CPV"]);
const REACH_BIDDING = new Set(["MANUAL_CPM", "TARGET_CPM", "FIXED_CPM", "FIXED_SHARE_OF_VOICE"]);
const VALUE_BIDDING = new Set(["MAXIMIZE_CONVERSION_VALUE", "TARGET_ROAS"]);
const CONVERSION_BIDDING = new Set(["MAXIMIZE_CONVERSIONS", "TARGET_CPA", "COMMISSION", "PERCENT_CPC"]);

/**
 * O que a campanha busca. Lances por visualização ou por mil impressões dizem
 * por si; nas outras vale a categoria de conversão mais frequente dos últimos
 * 30 dias. Sem conversão nenhuma, a estratégia de lances decide entre
 * conversão (que está zerada, e isso importa) e clique.
 */
export function googleResultType(bidding: string | null, kinds: Partial<Record<Kind, number>>): ResultType {
  if (bidding && VIEW_BIDDING.has(bidding)) return "video_view";
  if (bidding && REACH_BIDDING.has(bidding)) return "impressions";
  if (bidding && VALUE_BIDDING.has(bidding) && (kinds.purchase ?? 0) > 0) return "purchase";
  const [top] = (Object.entries(kinds) as Array<[Kind, number]>).filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1]);
  if (top) return top[0];
  if (bidding && VALUE_BIDDING.has(bidding)) return "purchase";
  return bidding && CONVERSION_BIDDING.has(bidding) ? "conversion" : "link_click";
}

// ---------------------------------------------------------------------------
// Situação da entrega
// ---------------------------------------------------------------------------

/** Situação do Google nos nomes que o PRISMA já usa. */
export function googleDelivery(level: AdLevel, status: string | null, primary: string | null, reasons: string[]) {
  const has = (r: string) => reasons.includes(r);
  if (level !== "campaign" && has("CAMPAIGN_PAUSED")) return "CAMPAIGN_PAUSED";
  if (level === "ad" && has("AD_GROUP_PAUSED")) return "ADSET_PAUSED";
  if (status === "PAUSED" || primary === "PAUSED") return "PAUSED";
  if (has("AD_GROUP_AD_DISAPPROVED")) return "DISAPPROVED";
  if (primary === "ENDED" || has("CAMPAIGN_ENDED")) return "ENDED";
  if (has("CAMPAIGN_PENDING")) return "SCHEDULED";
  if (has("AD_GROUP_AD_UNDER_REVIEW") && primary !== "ELIGIBLE") return "PENDING_REVIEW";
  if (primary === "PENDING") return level === "campaign" ? "SCHEDULED" : "PENDING_REVIEW";
  if (primary === "MISCONFIGURED" || primary === "NOT_ELIGIBLE") return "WITH_ISSUES";
  return status === "ENABLED" ? "ACTIVE" : status;
}

const BASE: Record<AdLevel, { from: string; id: string; name: string; parent: string | null }> = {
  campaign: { from: "campaign", id: "campaign.id", name: "campaign.name", parent: null },
  adset: { from: "ad_group", id: "ad_group.id", name: "ad_group.name", parent: "campaign.id" },
  ad: { from: "ad_group_ad", id: "ad_group_ad.ad.id", name: "ad_group_ad.ad.name", parent: "ad_group.id" },
};

/** O mesmo anúncio pode existir em mais de um grupo: o código inclui o grupo, como no Google. */
function keyOf(level: AdLevel, r: Row): { id: string; parentId: string | null; name: string | null } | null {
  const campaign = id(r.campaign?.id);
  const group = id(r.adGroup?.id);
  if (level === "campaign") return campaign ? { id: campaign, parentId: null, name: toText(r.campaign?.name) } : null;
  if (level === "adset") return group ? { id: group, parentId: campaign, name: toText(r.adGroup?.name) } : null;
  const ad = id(r.adGroupAd?.ad?.id);
  return ad && group ? { id: `${group}~${ad}`, parentId: group, name: toText(r.adGroupAd?.ad?.name) } : null;
}

const texts = (v: unknown): string[] =>
  (Array.isArray(v) ? (v as Array<{ text?: string }>) : []).map((x) => x.text ?? "").filter(Boolean);

/** Título e texto do anúncio, nos formatos que os têm. */
function adCopy(ad: Record<string, unknown> | undefined): { title: string | null; body: string | null } {
  const rsa = ad?.responsiveSearchAd as { headlines?: unknown; descriptions?: unknown } | undefined;
  const display = ad?.responsiveDisplayAd as { headlines?: unknown; descriptions?: unknown } | undefined;
  const headlines = [...texts(rsa?.headlines), ...texts(display?.headlines)];
  const descriptions = [...texts(rsa?.descriptions), ...texts(display?.descriptions)];
  return {
    title: headlines.slice(0, 3).join(" | ") || null,
    body: descriptions.slice(0, 2).join(" ") || null,
  };
}

/** Datas vêm no fuso da conta, "AAAA-MM-DD hh:mm:ss"; o fim "sem fim" é 2037. */
const day = (v: unknown): string | null => {
  const d = toText(v)?.slice(0, 10) ?? null;
  return d && /^\d{4}-\d{2}-\d{2}$/.test(d) && d < "2037" ? `${d}T12:00:00Z` : null;
};
const ISO = /^\d{4}-\d{2}-\d{2}$/;
const between = (r: DateRange) => {
  if (!ISO.test(r.since) || !ISO.test(r.until)) throw new Error("período inválido");
  return `segments.date BETWEEN '${r.since}' AND '${r.until}'`;
};

export class GoogleAdsClient implements AdsReader {
  readonly directDays = 30;
  readonly budgetsInUnits = true;
  private kinds = new Map<string, Map<string, Partial<Record<Kind, number>>>>();

  constructor(
    private readonly o: {
      token: string;
      version: string;
      /** Quem entrou, já conhecido na hora do login. */
      user: { id: string; name: string };
      /** Conta de administrador por onde cada conta é acessada. */
      via?: Map<string, string>;
      today?: () => string;
    },
  ) {}

  pauseSeconds(): number {
    return 0;
  }

  async me(): Promise<{ id: string; name: string }> {
    return this.o.user;
  }

  private async request<T>(path: string, action: string, init: { body?: unknown; login?: string }): Promise<T> {
    const res = await socialFetch(`${HOST}/${this.o.version}/${path}`, {
      method: init.body ? "POST" : "GET",
      headers: {
        Authorization: `Bearer ${this.o.token}`,
        ...(init.body ? { "Content-Type": "application/json" } : {}),
        ...(init.login ? { "login-customer-id": init.login } : {}),
      },
      body: init.body ? JSON.stringify(init.body) : undefined,
      network: "o Google",
      timeoutMs: 90_000,
    });
    const body = await readJson<T & GoogleAdsErrorBody>(res);
    if (!res.ok || body.error) throw googleAdsError(res.status, body, action);
    return body;
  }

  private async page(customer: string, query: string, action: string, after: string | null, login?: string) {
    if (!/^\d+$/.test(customer)) throw new IntegrationError("Número de conta do Google Ads inválido.", false);
    const r = await this.request<{ results?: Row[]; nextPageToken?: string }>(
      `customers/${customer}/googleAds:search`,
      action,
      { body: { query, ...(after ? { pageToken: after } : {}) }, login: login ?? this.o.via?.get(customer) },
    );
    const next = r.nextPageToken || null;
    return { rows: r.results ?? [], after: next !== after ? next : null };
  }

  private async all(customer: string, query: string, action: string, login?: string): Promise<Row[]> {
    const rows: Row[] = [];
    let after: string | null = null;
    for (let i = 0; i < MAX_PAGES; i++) {
      const p: { rows: Row[]; after: string | null } = await this.page(customer, query, action, after, login);
      rows.push(...p.rows);
      after = p.after;
      if (!after) return rows;
    }
    throw new IntegrationError(`O Google devolveu linhas demais ao ${action}.`, true, {
      providerCode: "too_much_data",
    });
  }

  /** Contas acessadas direto e as que estão abaixo de cada conta de administrador. */
  async adAccounts(): Promise<AdAccountInfo[]> {
    const { resourceNames } = await this.request<{ resourceNames?: string[] }>(
      "customers:listAccessibleCustomers",
      "listar as contas de anúncios",
      {},
    );
    const found = new Map<string, AdAccountInfo>();
    let lastError: IntegrationError | null = null;
    let read = 0;
    for (const name of resourceNames ?? []) {
      const root = name.replace(/^customers\//, "");
      if (!/^\d+$/.test(root)) continue;
      let rows: Row[];
      try {
        rows = await this.all(
          root,
          `SELECT customer_client.id, customer_client.descriptive_name, customer_client.currency_code, customer_client.time_zone,
             customer_client.manager, customer_client.status, customer_client.level FROM customer_client WHERE customer_client.status = 'ENABLED'`,
          "listar as contas de anúncios",
          root,
        );
        read++;
      } catch (err) {
        // Uma conta cancelada entre as acessíveis não impede de ler as outras.
        if (!(err instanceof IntegrationError) || err.code !== "permission") throw err;
        lastError = err;
        continue;
      }
      const self = rows.map((r) => r.customerClient!).find((c) => id(c?.id) === root);
      const managerName = self?.manager === true ? toText(self.descriptiveName) : null;
      for (const { customerClient: c } of rows) {
        const account = id(c?.id);
        const currency = toText(c?.currencyCode);
        if (!c || !account || c.manager === true || !currency) continue;
        // Acesso direto vale mais que o caminho por um administrador.
        const direct = account === root;
        if (found.has(account) && !direct) continue;
        found.set(account, {
          id: account,
          name: toText(c.descriptiveName) ?? account,
          currency,
          timezone: toText(c.timeZone) ?? "America/Sao_Paulo",
          status: 1,
          business: direct ? null : managerName,
          via: direct ? null : root,
        });
      }
    }
    if (read === 0 && lastError) throw lastError;
    return [...found.values()].sort((a, b) => a.name.localeCompare(b.name, "pt-BR"));
  }

  /** Conversões dos últimos 30 dias por categoria, para saber o que cada campanha busca. */
  private async campaignKinds(accountId: string) {
    const cached = this.kinds.get(accountId);
    if (cached) return cached;
    const until = this.o.today?.() ?? new Date().toISOString().slice(0, 10);
    const rows = await this.all(
      accountId,
      `SELECT campaign.id, segments.conversion_action_category, metrics.conversions FROM campaign
       WHERE ${between({ since: addDays(until, -30), until })} AND metrics.conversions > 0`,
      "ler as conversões",
    );
    const out = new Map<string, Partial<Record<Kind, number>>>();
    for (const r of rows) {
      const entity = id(r.campaign?.id);
      if (!entity) continue;
      const k = kindOf(r.segments?.conversionActionCategory);
      const m = out.get(entity) ?? {};
      m[k] = (m[k] ?? 0) + toNumber(r.metrics?.conversions);
      out.set(entity, m);
    }
    this.kinds.set(accountId, out);
    return out;
  }

  async entities(accountId: string, level: AdLevel, after: string | null): Promise<Page<EntityInfo>> {
    const alive = "campaign.status != 'REMOVED'";
    const query: Record<AdLevel, string> = {
      campaign: `SELECT campaign.id, campaign.name, campaign.status, campaign.primary_status, campaign.primary_status_reasons,
          campaign.advertising_channel_type, campaign.bidding_strategy_type, campaign.start_date_time, campaign.end_date_time,
          campaign_budget.amount_micros, campaign_budget.total_amount_micros FROM campaign WHERE ${alive}`,
      adset: `SELECT ad_group.id, ad_group.name, ad_group.status, ad_group.primary_status, ad_group.primary_status_reasons, campaign.id,
          campaign.bidding_strategy_type FROM ad_group WHERE ad_group.status != 'REMOVED' AND ${alive}`,
      ad: `SELECT ad_group_ad.ad.id, ad_group_ad.ad.name, ad_group_ad.ad.responsive_search_ad.headlines, ad_group_ad.ad.responsive_search_ad.descriptions,
          ad_group_ad.ad.responsive_display_ad.headlines, ad_group_ad.ad.responsive_display_ad.descriptions, ad_group_ad.status,
          ad_group_ad.primary_status, ad_group_ad.primary_status_reasons, ad_group.id, campaign.id
          FROM ad_group_ad WHERE ad_group_ad.status != 'REMOVED' AND ad_group.status != 'REMOVED' AND ${alive}`,
    };
    // O grupo segue a campanha, que é onde o Google decide os lances; o anúncio segue o grupo.
    const kinds = level === "ad" ? null : await this.campaignKinds(accountId);
    const page = await this.page(accountId, query[level], "listar as campanhas", after);
    return {
      after: page.after,
      rows: page.rows.flatMap((r): EntityInfo[] => {
        const key = keyOf(level, r);
        if (!key) return [];
        const own = (level === "campaign" ? r.campaign : level === "adset" ? r.adGroup : r.adGroupAd) ?? {};
        const copy = level === "ad" ? adCopy(r.adGroupAd?.ad) : { title: null, body: null };
        const bidding = toText(r.campaign?.biddingStrategyType);
        const primary = toText(own.primaryStatus);
        const total = level === "campaign" ? toNumber(r.campaignBudget?.totalAmountMicros) : 0;
        const daily = level === "campaign" && !total ? toNumber(r.campaignBudget?.amountMicros) : 0;
        const conversions = kinds?.get(id(r.campaign?.id) ?? "") ?? {};
        return [
          {
            id: key.id,
            parentId: key.parentId,
            name: key.name ?? copy.title ?? key.id,
            status: toText(own.status),
            effectiveStatus: googleDelivery(level, toText(own.status), primary, list(own.primaryStatusReasons)),
            objective: level === "campaign" ? toText(r.campaign?.advertisingChannelType) : null,
            optimizationGoal: level === "ad" ? null : bidding,
            customEvent: null,
            resultType: level === "ad" ? undefined : googleResultType(bidding, conversions),
            dailyBudget: daily ? String(micros(daily)) : null,
            lifetimeBudget: total ? String(micros(total)) : null,
            startsAt: level === "campaign" ? day(r.campaign?.startDateTime) : null,
            endsAt: level === "campaign" ? day(r.campaign?.endDateTime) : null,
            learningStage: primary === "LEARNING" ? "LEARNING" : null,
            learningResults: null,
            thumbnailUrl: null,
            creativeTitle: copy.title,
            creativeBody: copy.body,
          },
        ];
      }),
    };
  }

  /**
   * Números por dia. As conversões por categoria não podem ser pedidas junto
   * com gasto e cliques, então são duas consultas reunidas aqui; por isso o
   * período inteiro vem de uma vez, sem páginas para quem chama.
   */
  async dailyInsights(accountId: string, level: AdLevel, range: DateRange): Promise<Page<InsightRow>> {
    const b = BASE[level];
    const key = [b.id, b.name, ...(b.parent ? [b.parent] : []), "segments.date"].join(", ");
    const shares =
      level === "campaign"
        ? ", metrics.search_impression_share, metrics.search_budget_lost_impression_share, metrics.search_rank_lost_impression_share"
        : "";
    const base = await this.all(
      accountId,
      `SELECT ${key}, metrics.cost_micros, metrics.impressions, metrics.clicks, metrics.video_trueview_views${shares}
       FROM ${b.from} WHERE ${between(range)}`,
      "ler os números",
    );
    const conversions = await this.all(
      accountId,
      `SELECT ${key}, segments.conversion_action_category, metrics.conversions, metrics.conversions_value
       FROM ${b.from} WHERE ${between(range)} AND metrics.conversions > 0`,
      "ler as conversões",
    );
    const rows = new Map<string, InsightRow>();
    const rowFor = (r: Row): InsightRow | null => {
      const e = keyOf(level, r);
      const date = toText(r.segments?.date);
      if (!e || !date) return null;
      const found = rows.get(`${e.id}|${date}`);
      if (found) return found;
      const row: InsightRow = {
        entityId: e.id,
        name: e.name ?? e.id,
        parentId: e.parentId,
        objective: null,
        since: date,
        until: date,
        spend: 0,
        impressions: 0,
        reach: 0,
        frequency: 0,
        clicks: 0,
        linkClicks: 0,
        video3s: 0,
        thruplays: 0,
        actions: {},
        values: {},
      };
      rows.set(`${e.id}|${date}`, row);
      return row;
    };
    for (const r of base) {
      const row = rowFor(r);
      if (!row) continue;
      const m = r.metrics ?? {};
      row.spend = Math.max(0, micros(m.costMicros));
      row.impressions = toCount(m.impressions);
      row.clicks = toCount(m.clicks);
      row.linkClicks = row.clicks;
      row.thruplays = toCount(m.videoTrueviewViews);
      if (level === "campaign" && share(m.searchImpressionShare) !== null)
        row.search = {
          share: share(m.searchImpressionShare),
          lostBudget: share(m.searchBudgetLostImpressionShare),
          lostRank: share(m.searchRankLostImpressionShare),
        };
    }
    for (const r of conversions) {
      const row = rowFor(r);
      if (!row) continue;
      const action = KIND_ACTION[kindOf(r.segments?.conversionActionCategory)];
      const n = toNumber(r.metrics?.conversions);
      const value = toNumber(r.metrics?.conversionsValue);
      row.actions[action] = (row.actions[action] ?? 0) + n;
      row.actions[ALL_CONVERSIONS] = (row.actions[ALL_CONVERSIONS] ?? 0) + n;
      row.values[action] = (row.values[action] ?? 0) + value;
    }
    return { rows: [...rows.values()], after: null };
  }

  /** Os termos que mais gastaram no período, somados por campanha. */
  async searchTerms(accountId: string, range: DateRange): Promise<SearchTermRow[]> {
    const rows = await this.all(
      accountId,
      `SELECT campaign.id, search_term_view.search_term, search_term_view.status, metrics.cost_micros, metrics.impressions, metrics.clicks,
         metrics.conversions, metrics.conversions_value FROM search_term_view
       WHERE ${between(range)} AND metrics.clicks > 0 ORDER BY metrics.cost_micros DESC LIMIT ${TERM_LIMIT}`,
      "ler os termos de busca",
    );
    const out = new Map<string, SearchTermRow>();
    for (const r of rows) {
      const campaignId = id(r.campaign?.id);
      const term = toText(r.searchTermView?.searchTerm);
      if (!campaignId || !term) continue;
      const key = `${campaignId}|${term}`;
      const t = out.get(key) ?? {
        campaignId,
        term,
        status: toText(r.searchTermView?.status) ?? "NONE",
        spend: 0,
        impressions: 0,
        clicks: 0,
        conversions: 0,
        conversionValue: 0,
      };
      const m = r.metrics ?? {};
      t.spend += micros(m.costMicros);
      t.impressions += toCount(m.impressions);
      t.clicks += toCount(m.clicks);
      t.conversions += toNumber(m.conversions);
      t.conversionValue += toNumber(m.conversionsValue);
      out.set(key, t);
    }
    return [...out.values()];
  }
}
