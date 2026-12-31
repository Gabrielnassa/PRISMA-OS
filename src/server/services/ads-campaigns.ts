import { z } from "zod";
import { many, maybeOne, one, userCtx, withTx, type Queryable } from "../db";
import type { AuthContext } from "../auth/types";
import { assertCan } from "../authz/permissions";
import { NotFoundError } from "../errors";
import {
  addDays,
  dateInTimeZone,
  daysBetween,
  daysInMonth,
  eachDay,
  previousWindow,
  windowEnding,
  type DateWindow,
} from "@/lib/ads/dates";
import type { AdGoal } from "@/lib/ads/goals";
import { AD_PLATFORMS, type AdPlatform } from "@/lib/ads/platforms";
import {
  changePct,
  ratio,
  searchShare,
  sumDays,
  type DailyMetrics,
  type MetricTotals,
  type SearchShare,
} from "@/lib/ads/metrics";
import { isResultType, type ResultType } from "@/lib/ads/results";
import type { ActionType, Evaluation, Verdict } from "@/lib/ads/verdict";
import type { AdLevel } from "../integrations/ads-reader";
import { requireClient } from "./clients";
import {
  accountDaysByType,
  evaluateEntity,
  evaluationSince,
  loadDays,
  loadEntities,
  loadGoals,
  loadPacing,
  type AdEntityRow,
} from "./ads-data";
import { listDiagnoses, type Diagnosis, type DiagnosisStatus } from "./ads-diagnoses";

/** Leitura das campanhas para as telas, o MCP e os relatórios. Tudo passa pelo RLS da pessoa. */

export const PERIODS = ["7", "14", "28", "mes"] as const;
export type Period = (typeof PERIODS)[number];
export const PERIOD_LABELS: Record<Period, string> = {
  "7": "Últimos 7 dias",
  "14": "Últimos 14 dias",
  "28": "Últimos 28 dias",
  mes: "Este mês",
};
export const isPeriod = (v: unknown): v is Period => (PERIODS as readonly unknown[]).includes(v);

/** Dias completos do período, no fuso da conta. No dia 1, "este mês" ainda não tem dia completo. */
export function periodWindow(period: Period, today: string): DateWindow {
  const until = addDays(today, -1);
  if (period !== "mes") return windowEnding(until, Number(period));
  const elapsed = Number(today.slice(8, 10)) - 1;
  return elapsed > 0 ? windowEnding(until, elapsed) : { since: today, until, days: 0 };
}

/** Um diagnóstico mais velho que isso não descreve mais a campanha. */
const FRESH_DAYS = 3;

export interface CampaignRow {
  id: string;
  externalId: string;
  name: string;
  clientId: string;
  clientName: string;
  accountId: string;
  accountName: string;
  platform: AdPlatform;
  currency: string;
  isDemo: boolean;
  objective: string | null;
  resultType: ResultType;
  effectiveStatus: string | null;
  dailyBudget: number | null;
  verdict: Verdict;
  summary: string;
  action: ActionType | null;
  diagnosisId: string | null;
  diagnosisDate: string | null;
  diagnosisStatus: DiagnosisStatus | null;
  window: DateWindow;
  totals: MetricTotals;
  previous: MetricTotals;
  /** Pessoas únicas no período; nulo quando a plataforma não informou para este período exato. */
  reach: number | null;
  frequency: number | null;
  /** Meta do cliente, quando vale para esta campanha. */
  goal: Pick<AdGoal, "targetCostPerResult" | "targetRoas"> | null;
  /** Variação do custo por resultado em relação ao período anterior, em %. */
  trendPct: number | null;
  lastSyncedAt: string | null;
}

export interface CampaignFilter {
  clientId?: string;
  verdict?: Verdict;
  platform?: AdPlatform;
  period?: Period;
}

type Sums = {
  entity_id: string;
  slot: "now" | "before";
  spend: number;
  impressions: number;
  clicks: number;
  link_clicks: number;
  landing_page_views: number;
  results: number;
  conversion_value: number;
  video_3s: number;
  thruplays: number;
};

const emptyDay = (date: string): DailyMetrics => ({
  date,
  spend: 0,
  impressions: 0,
  reach: 0,
  clicks: 0,
  linkClicks: 0,
  landingPageViews: 0,
  results: 0,
  conversionValue: 0,
  video3s: 0,
  thruplays: 0,
});

const VERDICT_ORDER: Record<Verdict, number> = { ruim: 0, atencao: 1, sem_dados: 2, boa: 3 };

/** Campanhas ativas ou com gasto no período, do que pede ação para o que vai bem. */
export async function listCampaigns(
  auth: AuthContext,
  filter: CampaignFilter = {},
  now = new Date(),
): Promise<CampaignRow[]> {
  assertCan(auth.role, "ads.view");
  const rows = await withTx(userCtx(auth.userId), async (tx) => {
    if (filter.clientId) await requireClient(tx, auth, filter.clientId);
    return campaignRows(tx, auth.organizationId, filter, now);
  });
  return rows
    .filter((r) => r.effectiveStatus === "ACTIVE" || r.totals.spend > 0)
    .filter((r) => !filter.verdict || r.verdict === filter.verdict)
    .sort(
      (a, b) =>
        VERDICT_ORDER[a.verdict] - VERDICT_ORDER[b.verdict] ||
        b.totals.spend - a.totals.spend ||
        a.name.localeCompare(b.name, "pt-BR"),
    );
}

async function campaignRows(
  tx: Queryable,
  organizationId: string,
  filter: CampaignFilter & { campaignId?: string },
  now: Date,
): Promise<CampaignRow[]> {
  const period = filter.period ?? "7";
  const accounts = await many<{ id: string; client_id: string; timezone: string }>(
    tx,
    `SELECT a.id, a.client_id, a.timezone FROM ad_accounts a JOIN clients c ON c.id = a.client_id
     WHERE a.organization_id = $1 AND ($2::uuid IS NULL OR a.client_id = $2) AND ($2::uuid IS NOT NULL OR $3::uuid IS NOT NULL OR c.status <> 'archived')
       AND ($3::uuid IS NULL OR a.id = (SELECT ad_account_id FROM ad_entities WHERE id = $3))
       AND ($4::text IS NULL OR a.platform = $4)`,
    [organizationId, filter.clientId ?? null, filter.campaignId ?? null, filter.platform ?? null],
  );
  if (accounts.length === 0) return [];
  // Cada conta tem o próprio fuso: "ontem" pode ser um dia diferente em cada uma.
  const windows = new Map(accounts.map((a) => [a.id, periodWindow(period, dateInTimeZone(now, a.timezone))]));
  const ranges = [...windows].flatMap(([account, w]) => {
    const before = previousWindow(w);
    return w.days === 0
      ? []
      : [
          { account, slot: "now", since: w.since, until: w.until },
          { account, slot: "before", since: before.since, until: before.until },
        ];
  });
  const [entities, sums, reaches] = [
    await many<{
      id: string;
      external_id: string;
      name: string;
      client_id: string;
      client_name: string;
      account_id: string;
      account_name: string;
      platform: AdPlatform;
      currency: string;
      is_demo: boolean;
      objective: string | null;
      result_type: string;
      effective_status: string | null;
      daily_budget: number | null;
      last_synced_at: Date | null;
      diagnosis_id: string | null;
      verdict: Verdict | null;
      summary: string | null;
      action: ActionType | null;
      diagnosis_date: string | null;
      diagnosis_status: DiagnosisStatus | null;
    }>(
      tx,
      `SELECT e.id, e.external_id, e.name, e.client_id, c.name AS client_name, a.id AS account_id, a.name AS account_name, a.platform, a.currency, a.is_demo,
              e.objective, e.result_type, e.effective_status, e.daily_budget::float8 AS daily_budget, a.last_synced_at,
              d.id AS diagnosis_id, d.verdict, d.summary, d.action, d.date::text AS diagnosis_date, d.status AS diagnosis_status
       FROM ad_entities e JOIN ad_accounts a ON a.id = e.ad_account_id JOIN clients c ON c.id = e.client_id
       LEFT JOIN LATERAL (SELECT * FROM ad_diagnoses x WHERE x.entity_id = e.id ORDER BY x.date DESC LIMIT 1) d ON true
       WHERE e.ad_account_id = ANY($1::uuid[]) AND e.level = 'campaign' AND ($2::uuid IS NULL OR e.id = $2)`,
      [accounts.map((a) => a.id), filter.campaignId ?? null],
    ),
    await many<Sums>(
      tx,
      `SELECT m.entity_id, w.slot, sum(m.spend)::float8 AS spend, sum(m.impressions)::float8 AS impressions, sum(m.clicks)::float8 AS clicks,
              sum(m.link_clicks)::float8 AS link_clicks, sum(m.landing_page_views)::float8 AS landing_page_views, sum(m.results)::float8 AS results,
              sum(m.conversion_value)::float8 AS conversion_value, sum(m.video_3s)::float8 AS video_3s, sum(m.thruplays)::float8 AS thruplays
       FROM jsonb_to_recordset($1::jsonb) AS w(account uuid, slot text, since date, until date)
       JOIN ad_entities e ON e.ad_account_id = w.account AND e.level = 'campaign' AND ($2::uuid IS NULL OR e.id = $2)
       JOIN ad_metrics_daily m ON m.entity_id = e.id AND m.date BETWEEN w.since AND w.until
       GROUP BY m.entity_id, w.slot`,
      [JSON.stringify(ranges), filter.campaignId ?? null],
    ),
    await many<{ entity_id: string; reach: number }>(
      tx,
      `SELECT m.entity_id, (m.reach_windows->>$2)::float8 AS reach
       FROM jsonb_to_recordset($1::jsonb) AS w(account uuid, slot text, until date)
       JOIN ad_entities e ON e.ad_account_id = w.account AND e.level = 'campaign'
       JOIN ad_metrics_daily m ON m.entity_id = e.id AND m.date = w.until
       WHERE w.slot = 'now' AND m.reach_windows ? $2`,
      [JSON.stringify(ranges), period],
    ),
  ];
  const goals = new Map<string, AdGoal | null>();
  for (const id of new Set(entities.map((e) => e.client_id))) goals.set(id, (await loadGoals(tx, id)).goal);
  const totalsOf = (id: string, slot: Sums["slot"]) => {
    const s = sums.find((x) => x.entity_id === id && x.slot === slot);
    return sumDays(
      s
        ? [
            {
              ...emptyDay(""),
              spend: s.spend,
              impressions: s.impressions,
              clicks: s.clicks,
              linkClicks: s.link_clicks,
              landingPageViews: s.landing_page_views,
              results: s.results,
              conversionValue: s.conversion_value,
              video3s: s.video_3s,
              thruplays: s.thruplays,
            },
          ]
        : [],
    );
  };
  const reachOf = new Map(reaches.map((r) => [r.entity_id, r.reach]));
  return entities.map((e) => {
    const resultType: ResultType = isResultType(e.result_type) ? e.result_type : "link_click";
    const window = windows.get(e.account_id)!;
    const totals = totalsOf(e.id, "now");
    const previous = totalsOf(e.id, "before");
    const reach = reachOf.get(e.id) ?? null;
    const goal = goals.get(e.client_id) ?? null;
    const applies = goal && goal.resultType === resultType && goal.currency === e.currency;
    const yesterday = addDays(dateInTimeZone(now, accounts.find((a) => a.id === e.account_id)!.timezone), -1);
    const fresh = e.diagnosis_date !== null && daysBetween(e.diagnosis_date, yesterday) <= FRESH_DAYS;
    return {
      id: e.id,
      externalId: e.external_id,
      name: e.name,
      clientId: e.client_id,
      clientName: e.client_name,
      accountId: e.account_id,
      accountName: e.account_name,
      platform: e.platform,
      currency: e.currency,
      isDemo: e.is_demo,
      objective: e.objective,
      resultType,
      effectiveStatus: e.effective_status,
      dailyBudget: e.daily_budget,
      verdict: fresh ? e.verdict! : "sem_dados",
      summary: fresh ? e.summary! : "Sem leitura recente para avaliar.",
      action: fresh ? e.action : null,
      diagnosisId: fresh ? e.diagnosis_id : null,
      diagnosisDate: fresh ? e.diagnosis_date : null,
      diagnosisStatus: fresh ? e.diagnosis_status : null,
      window,
      totals,
      previous,
      reach,
      frequency: reach ? ratio(totals.impressions, reach) : null,
      goal: applies ? { targetCostPerResult: goal.targetCostPerResult, targetRoas: goal.targetRoas } : null,
      trendPct: changePct(totals.cpa, previous.cpa),
      lastSyncedAt: e.last_synced_at?.toISOString() ?? null,
    };
  });
}

/** Um item da abertura da campanha: conjunto ou anúncio, com o mesmo veredito por regras. */
export interface BreakdownRow {
  id: string;
  level: AdLevel;
  parentId: string | null;
  name: string;
  effectiveStatus: string | null;
  thumbnailUrl: string | null;
  creativeTitle: string | null;
  creativeBody: string | null;
  dailyBudget: number | null;
  learningStage: string | null;
  verdict: Verdict;
  summary: string;
  totals: MetricTotals;
  reach: number | null;
  frequency: number | null;
}

export interface SearchTerm {
  term: string;
  /** ADDED = já é palavra-chave; EXCLUDED = já negativado. */
  status: string;
  spend: number;
  clicks: number;
  conversions: number;
  costPerConversion: number | null;
}

/** Pesquisa do Google: presença nas buscas e os termos que gastaram. */
export interface SearchPanel {
  share: SearchShare | null;
  /** Período dos termos (30 dias), diferente do período da tela. */
  terms: {
    since: string;
    until: string;
    rows: SearchTerm[];
    total: number;
    wasted: number;
    wastedTerms: number;
  } | null;
}

export interface CampaignDetail {
  campaign: CampaignRow;
  /** Diagnóstico do dia (o mais novo), se recente. */
  diagnosis: Diagnosis | null;
  /** Diagnósticos anteriores, do mais novo para o mais antigo. */
  history: Diagnosis[];
  /** Um item por dia do período; `null` nos dias sem número. */
  daily: Array<{ date: string; metrics: DailyMetrics | null }>;
  adsets: BreakdownRow[];
  ads: BreakdownRow[];
  /** Avaliação da campanha com os números de agora (a mesma conta do diagnóstico). */
  evaluation: Evaluation;
  /** Nulo fora do Google. */
  search: SearchPanel | null;
}

const TERMS_SHOWN = 25;

async function searchTerms(tx: Queryable, campaignId: string): Promise<SearchPanel["terms"]> {
  const rows = await many<SearchTerm & { since: string; until: string }>(
    tx,
    `SELECT term, status, spend::float8 AS spend, clicks::float8 AS clicks, conversions::float8 AS conversions, since::text AS since, until::text AS until,
            CASE WHEN conversions > 0 THEN (spend / conversions)::float8 END AS "costPerConversion"
     FROM ad_search_terms WHERE entity_id = $1 ORDER BY spend DESC, term`,
    [campaignId],
  );
  if (rows.length === 0) return null;
  const wasted = rows.filter((r) => r.conversions === 0 && r.status !== "EXCLUDED");
  return {
    since: rows[0]!.since,
    until: rows[0]!.until,
    rows: rows.slice(0, TERMS_SHOWN),
    total: rows.length,
    wasted: wasted.reduce((s, r) => s + r.spend, 0),
    wastedTerms: wasted.length,
  };
}

export async function getCampaign(
  auth: AuthContext,
  campaignId: string,
  period: Period = "14",
  now = new Date(),
): Promise<CampaignDetail> {
  assertCan(auth.role, "ads.view");
  if (!z.string().uuid().safeParse(campaignId).success) throw new NotFoundError("Campanha não encontrada.");
  const data = await withTx(userCtx(auth.userId), async (tx) => {
    const [campaign] = await campaignRows(tx, auth.organizationId, { campaignId, period }, now);
    if (!campaign) throw new NotFoundError("Campanha não encontrada.");
    const { timezone } = await one<{ timezone: string }>(tx, "SELECT timezone FROM ad_accounts WHERE id = $1", [
      campaign.accountId,
    ]);
    const today = dateInTimeZone(now, timezone);
    const { goal, thresholds } = await loadGoals(tx, campaign.clientId);
    const all = await loadEntities(tx, campaign.accountId);
    const campaigns = all.filter((e) => e.level === "campaign");
    const root = campaigns.find((e) => e.id === campaignId)!;
    const adsets = all.filter((e) => e.level === "adset" && e.parentId === campaignId);
    const ads = all.filter((e) => e.level === "ad" && adsets.some((s) => s.id === e.parentId));
    const since = evaluationSince(today, thresholds);
    const from = campaign.window.since < since ? campaign.window.since : since;
    const days = await loadDays(
      tx,
      [...campaigns, ...adsets, ...ads].map((e) => e.id),
      from,
    );
    const ctx = {
      platform: campaign.platform,
      today,
      currency: campaign.currency,
      goal,
      thresholds,
      pacing: await loadPacing(tx, campaign.clientId, now),
      accountDays: accountDaysByType(campaigns, days),
    };
    const own = [root, ...adsets, ...ads];
    const breakdown = (e: AdEntityRow): BreakdownRow => {
      const evaluation = evaluateEntity(e, own, days, { ...ctx, pacing: null });
      const totals = sumDays(days.get(e.id)!.days, campaign.window);
      const reach = days.get(e.id)!.reach.get(campaign.window.until)?.[period] ?? null;
      return {
        id: e.id,
        level: e.level,
        parentId: e.parentId,
        name: e.name,
        effectiveStatus: e.effectiveStatus,
        thumbnailUrl: e.thumbnailUrl,
        creativeTitle: e.creativeTitle,
        creativeBody: e.creativeBody,
        dailyBudget: e.dailyBudget,
        learningStage: e.learningStage,
        verdict: evaluation.verdict,
        summary: evaluation.summary,
        totals,
        reach,
        frequency: reach ? ratio(totals.impressions, reach) : null,
      };
    };
    const byDate = new Map(days.get(campaignId)!.days.map((d) => [d.date, d]));
    const bySpend = (a: BreakdownRow, b: BreakdownRow) => b.totals.spend - a.totals.spend;
    return {
      campaign,
      evaluation: evaluateEntity(root, own, days, ctx),
      search:
        campaign.platform === "google"
          ? {
              share: searchShare(days.get(campaignId)!.days, campaign.window),
              terms: await searchTerms(tx, campaignId),
            }
          : null,
      daily: eachDay(campaign.window).map((date) => {
        const metrics = byDate.get(date);
        return { date, metrics: metrics && metrics.impressions + metrics.spend > 0 ? metrics : null };
      }),
      adsets: adsets.map(breakdown).sort(bySpend),
      ads: ads.map(breakdown).sort(bySpend),
    };
  });
  const history = await listDiagnoses(auth, campaignId);
  const diagnosis = history.find((d) => d.id === data.campaign.diagnosisId) ?? null;
  return { ...data, diagnosis, history: history.filter((d) => d.id !== diagnosis?.id) };
}

export interface MonthlyAdTotals {
  clientId: string;
  /** AAAA-MM. */
  month: string;
  /** Um item por moeda das contas do cliente; vazio sem conta ou sem números no mês. */
  byCurrency: Array<{
    currency: string;
    spend: number;
    /** Valor das compras informado pelas plataformas. */
    conversionValue: number;
    /** Resultados separados por tipo: leads e cliques não se somam. */
    results: Array<{ type: ResultType; count: number; spend: number; costPerResult: number | null }>;
  }>;
  /** Último dia com número no mês. */
  through: string | null;
  /** O mês terminou e todas as contas foram lidas depois do fim dele, desde o primeiro dia. */
  complete: boolean;
  lastSyncedAt: string | null;
}

/** Plataformas com conta ligada: a tela só mostra o filtro quando há mais de uma. */
export async function linkedPlatforms(auth: AuthContext): Promise<AdPlatform[]> {
  assertCan(auth.role, "ads.view");
  const rows = await withTx(userCtx(auth.userId), (tx) =>
    many<{ platform: AdPlatform }>(tx, "SELECT DISTINCT platform FROM ad_accounts WHERE organization_id = $1", [
      auth.organizationId,
    ]),
  );
  return AD_PLATFORMS.filter((p) => rows.some((r) => r.platform === p));
}

/** Gasto e resultados de um cliente no mês, pelos números já lidos (não consulta as plataformas). */
export async function monthlyAdTotals(auth: AuthContext, clientId: string, month: string): Promise<MonthlyAdTotals> {
  assertCan(auth.role, "ads.view");
  const m = z
    .string()
    .regex(/^\d{4}-(0[1-9]|1[0-2])$/, "Mês inválido.")
    .parse(month);
  const first = `${m}-01`;
  const last = `${m}-${String(daysInMonth(first)).padStart(2, "0")}`;
  return withTx(userCtx(auth.userId), async (tx) => {
    await requireClient(tx, auth, clientId);
    const rows = await many<{
      currency: string;
      result_type: string;
      spend: number;
      value: number;
      results: number;
      through: string;
    }>(
      tx,
      `SELECT a.currency, m.result_type, sum(m.spend)::float8 AS spend, sum(m.conversion_value)::float8 AS value, sum(m.results)::float8 AS results,
              max(m.date)::text AS through
       FROM ad_metrics_daily m JOIN ad_entities e ON e.id = m.entity_id AND e.level = 'campaign' JOIN ad_accounts a ON a.id = e.ad_account_id
       WHERE m.client_id = $1 AND m.date BETWEEN $2::date AND $3::date GROUP BY a.currency, m.result_type ORDER BY a.currency, spend DESC`,
      [clientId, first, last],
    );
    const sync = await maybeOne<{ last: Date | null; oldest: Date | null; accounts: number; complete: boolean | null }>(
      tx,
      `SELECT max(last_synced_at) AS last, min(last_synced_at) AS oldest, count(*)::int AS accounts,
              bool_and(last_synced_at IS NOT NULL AND (last_synced_at AT TIME ZONE timezone)::date > $2::date
                       AND backfilled_at IS NOT NULL AND (backfilled_at AT TIME ZONE timezone)::date - 90 <= $3::date) AS complete
       FROM ad_accounts WHERE client_id = $1`,
      [clientId, last, first],
    );
    const currencies = [...new Set(rows.map((r) => r.currency))];
    return {
      clientId,
      month: m,
      byCurrency: currencies.map((currency) => {
        const mine = rows.filter((r) => r.currency === currency);
        const cents = (v: number) => Math.round(v * 100) / 100;
        return {
          currency,
          spend: cents(mine.reduce((s, r) => s + r.spend, 0)),
          conversionValue: cents(mine.reduce((s, r) => s + r.value, 0)),
          results: mine.map((r) => ({
            type: isResultType(r.result_type) ? r.result_type : "link_click",
            count: r.results,
            spend: cents(r.spend),
            costPerResult: ratio(r.spend, r.results),
          })),
        };
      }),
      through: rows.reduce<string | null>((a, r) => (a === null || r.through > a ? r.through : a), null),
      complete: sync?.complete ?? false,
      lastSyncedAt: sync?.last?.toISOString() ?? null,
    };
  });
}
