import { many, maybeOne, type Queryable } from "../db";
import { addDays, dateInTimeZone } from "@/lib/ads/dates";
import { DEFAULT_THRESHOLDS, resolveThresholds, type AdGoal, type Thresholds } from "@/lib/ads/goals";
import { mergeByDay, type DailyMetrics } from "@/lib/ads/metrics";
import { monthPacing, type Pacing } from "@/lib/ads/pacing";
import { isResultType, type ResultType } from "@/lib/ads/results";
import type { AdPlatform } from "@/lib/ads/platforms";
import { evaluate, type Evaluation } from "@/lib/ads/verdict";
import type { AdLevel } from "../integrations/ads-reader";

/** Leituras do banco usadas pelo diagnóstico e pelas telas de campanhas (o RLS vem da transação recebida). */

export interface AdEntityRow {
  id: string;
  level: AdLevel;
  parentId: string | null;
  externalId: string;
  name: string;
  effectiveStatus: string | null;
  objective: string | null;
  resultType: ResultType;
  dailyBudget: number | null;
  lifetimeBudget: number | null;
  learningStage: string | null;
  learningResults: number | null;
  thumbnailUrl: string | null;
  creativeTitle: string | null;
  creativeBody: string | null;
}

/** Entidades de uma conta; com `campaignId`, só a campanha e o que está dentro dela. */
export async function loadEntities(tx: Queryable, accountId: string, campaignId?: string): Promise<AdEntityRow[]> {
  const rows = await many<Omit<AdEntityRow, "resultType"> & { resultType: string }>(
    tx,
    `SELECT id, level, parent_id AS "parentId", external_id AS "externalId", name, effective_status AS "effectiveStatus", objective,
            result_type AS "resultType", daily_budget::float8 AS "dailyBudget", lifetime_budget::float8 AS "lifetimeBudget",
            learning_stage AS "learningStage", learning_results AS "learningResults", thumbnail_url AS "thumbnailUrl",
            creative_title AS "creativeTitle", creative_body AS "creativeBody"
     FROM ad_entities WHERE ad_account_id = $1
       AND ($2::uuid IS NULL OR id = $2 OR parent_id = $2 OR parent_id IN (SELECT id FROM ad_entities WHERE parent_id = $2))
     ORDER BY lower(name), external_id`,
    [accountId, campaignId ?? null],
  );
  return rows.map((r) => ({ ...r, resultType: isResultType(r.resultType) ? r.resultType : "link_click" }));
}

export type EntityDays = Map<string, { days: DailyMetrics[]; reach: Map<string, Record<string, number>> }>;

/** Números por dia das entidades pedidas, de `since` em diante. */
export async function loadDays(tx: Queryable, entityIds: string[], since: string): Promise<EntityDays> {
  const out: EntityDays = new Map(entityIds.map((id) => [id, { days: [], reach: new Map() }]));
  if (entityIds.length === 0) return out;
  const rows = await many<
    DailyMetrics & {
      entity_id: string;
      reach_windows: Record<string, number>;
      share: number | null;
      lost_budget: number | null;
      lost_rank: number | null;
    }
  >(
    tx,
    `SELECT entity_id, date::text AS date, spend::float8 AS spend, impressions, reach, clicks, link_clicks AS "linkClicks",
            landing_page_views AS "landingPageViews", results::float8 AS results, conversion_value::float8 AS "conversionValue",
            video_3s AS "video3s", thruplays, reach_windows, search_share::float8 AS share, search_lost_budget::float8 AS lost_budget,
            search_lost_rank::float8 AS lost_rank
     FROM ad_metrics_daily WHERE entity_id = ANY($1::uuid[]) AND date >= $2::date ORDER BY entity_id, date`,
    [entityIds, since],
  );
  for (const { entity_id, reach_windows, share, lost_budget, lost_rank, ...day } of rows) {
    const e = out.get(entity_id)!;
    e.days.push(
      share === null ? day : { ...day, search: { share, lostBudget: lost_budget ?? 0, lostRank: lost_rank ?? 0 } },
    );
    if (Object.keys(reach_windows).length) e.reach.set(day.date, reach_windows);
  }
  return out;
}

export async function loadGoals(
  tx: Queryable,
  clientId: string,
): Promise<{ goal: AdGoal | null; thresholds: Thresholds; updatedAt: string | null }> {
  const r = await maybeOne<{
    result_type: string;
    currency: string;
    cost: number | null;
    roas: number | null;
    budget: number | null;
    thresholds: unknown;
    updated_at: Date;
  }>(
    tx,
    `SELECT result_type, currency, target_cost_per_result::float8 AS cost, target_roas::float8 AS roas, monthly_budget::float8 AS budget, thresholds, updated_at
     FROM client_ad_goals WHERE client_id = $1`,
    [clientId],
  );
  if (!r || !isResultType(r.result_type)) return { goal: null, thresholds: DEFAULT_THRESHOLDS, updatedAt: null };
  return {
    goal: {
      resultType: r.result_type,
      currency: r.currency,
      targetCostPerResult: r.cost,
      targetRoas: r.roas,
      monthlyBudget: r.budget,
    },
    thresholds: resolveThresholds(r.thresholds),
    updatedAt: r.updated_at.toISOString(),
  };
}

/** Gasto diário das contas do cliente numa moeda (soma das campanhas), de `since` até ontem. */
export async function clientDailySpend(
  tx: Queryable,
  clientId: string,
  currency: string,
  since: string,
): Promise<DailyMetrics[]> {
  const rows = await many<{ date: string; spend: number }>(
    tx,
    `SELECT m.date::text AS date, sum(m.spend)::float8 AS spend
     FROM ad_metrics_daily m JOIN ad_entities e ON e.id = m.entity_id AND e.level = 'campaign' JOIN ad_accounts a ON a.id = e.ad_account_id
     WHERE m.client_id = $1 AND a.currency = $2 AND m.date >= $3::date GROUP BY m.date ORDER BY m.date`,
    [clientId, currency, since],
  );
  return rows.map((r) => ({
    date: r.date,
    spend: r.spend,
    impressions: 0,
    reach: 0,
    clicks: 0,
    linkClicks: 0,
    landingPageViews: 0,
    results: 0,
    conversionValue: 0,
    video3s: 0,
    thruplays: 0,
  }));
}

export async function loadPacing(tx: Queryable, clientId: string, now: Date): Promise<Pacing | null> {
  const { goal, thresholds } = await loadGoals(tx, clientId);
  if (!goal?.monthlyBudget) return null;
  const account = await maybeOne<{ timezone: string }>(
    tx,
    "SELECT timezone FROM ad_accounts WHERE client_id = $1 AND currency = $2 ORDER BY created_at LIMIT 1",
    [clientId, goal.currency],
  );
  if (!account) return null;
  const today = dateInTimeZone(now, account.timezone);
  return monthPacing({
    today,
    monthlyBudget: goal.monthlyBudget,
    days: await clientDailySpend(tx, clientId, goal.currency, addDays(today, -31)),
    tolerancePct: thresholds.pacingTolerancePct,
  });
}

export interface AccountContext {
  platform: AdPlatform;
  today: string;
  currency: string;
  goal: AdGoal | null;
  thresholds: Thresholds;
  pacing: Pacing | null;
  /** Dias da conta por tipo de resultado (soma das campanhas). */
  accountDays: Map<ResultType, DailyMetrics[]>;
}

/** Primeiro dia que o veredito precisa ler. */
export function evaluationSince(today: string, t: Thresholds): string {
  return addDays(today, -Math.max(t.windowDays + t.baselineDays, 16) - 1);
}

export function accountDaysByType(campaigns: AdEntityRow[], days: EntityDays): Map<ResultType, DailyMetrics[]> {
  const byType = new Map<ResultType, DailyMetrics[]>();
  for (const c of campaigns) byType.set(c.resultType, [...(byType.get(c.resultType) ?? []), ...days.get(c.id)!.days]);
  return new Map([...byType].map(([type, rows]) => [type, mergeByDay(rows)]));
}

/** Aprendizado e problemas de uma entidade, olhando também o que está dentro dela. */
function deliveryOf(entity: AdEntityRow, all: AdEntityRow[], days: EntityDays, since: string) {
  // No Google, quem aprende é a campanha (a estratégia de lances), não o grupo.
  const parentOf = (e: AdEntityRow | undefined) => all.find((x) => x.id === e?.parentId);
  const campaign =
    entity.level === "campaign" ? entity : parentOf(entity.level === "adset" ? entity : parentOf(entity));
  const campaignLearning = campaign?.learningStage === "LEARNING";
  const adsets =
    entity.level === "campaign"
      ? all.filter((e) => e.level === "adset" && e.parentId === entity.id)
      : all.filter((e) => e.id === (entity.level === "adset" ? entity.id : entity.parentId));
  const active = adsets.filter((a) => a.effectiveStatus === "ACTIVE");
  const spend = (a: AdEntityRow) =>
    (days.get(a.id)?.days ?? []).reduce((s, d) => (d.date >= since ? s + d.spend : s), 0);
  const learning = active.filter((a) => a.learningStage === "LEARNING");
  const total = active.reduce((s, a) => s + spend(a), 0);
  const inLearning = learning.reduce((s, a) => s + spend(a), 0);
  const ads = all.filter((e) => e.level === "ad" && (e.id === entity.id || adsets.some((a) => a.id === e.parentId)));
  const rejected = ads.filter((a) => a.effectiveStatus === "DISAPPROVED").map((a) => a.name);
  const issues = [entity, ...adsets, ...ads].filter(
    (e, i, list) => e.effectiveStatus === "WITH_ISSUES" && list.findIndex((x) => x.id === e.id) === i,
  ).length;
  return {
    learning: {
      // Em aprendizado quando pelo menos metade do gasto recente está em conjuntos que ainda aprendem.
      active:
        campaignLearning ||
        (learning.length > 0 && (total > 0 ? inLearning / total >= 0.5 : learning.length === active.length)),
      results: learning.length ? Math.max(...learning.map((a) => a.learningResults ?? 0)) : null,
    },
    issues: [
      ...(rejected.length
        ? [
            `${rejected.length === 1 ? "1 anúncio recusado" : `${rejected.length} anúncios recusados`} (${rejected.slice(0, 3).join(", ")}${rejected.length > 3 ? " e outros" : ""})`,
          ]
        : []),
      ...(issues ? [issues === 1 ? "1 item com problema de entrega" : `${issues} itens com problema de entrega`] : []),
    ],
  };
}

/** Roda o motor de veredito para uma campanha, conjunto ou anúncio. */
export function evaluateEntity(
  entity: AdEntityRow,
  all: AdEntityRow[],
  days: EntityDays,
  ctx: AccountContext,
): Evaluation {
  const own = days.get(entity.id) ?? { days: [], reach: new Map<string, Record<string, number>>() };
  const until = addDays(ctx.today, -1);
  return evaluate({
    platform: ctx.platform,
    today: ctx.today,
    currency: ctx.currency,
    resultType: entity.resultType,
    days: own.days,
    accountDays: ctx.accountDays.get(entity.resultType) ?? [],
    goal: ctx.goal,
    thresholds: ctx.thresholds,
    ...deliveryOf(entity, all, days, addDays(until, -(ctx.thresholds.windowDays - 1))),
    reach7d: {
      current: own.reach.get(until)?.["7"] ?? null,
      previous: own.reach.get(addDays(until, -7))?.["7"] ?? null,
    },
    pacing: ctx.pacing,
  });
}
