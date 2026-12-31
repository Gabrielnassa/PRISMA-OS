import type { DateWindow } from "./dates";

/** Números de um dia de uma campanha, conjunto, anúncio ou da conta inteira. */
export interface DailyMetrics {
  date: string;
  spend: number;
  impressions: number;
  /** Pessoas únicas NO DIA. Não se soma entre dias. */
  reach: number;
  clicks: number;
  linkClicks: number;
  landingPageViews: number;
  results: number;
  conversionValue: number;
  video3s: number;
  thruplays: number;
  /** Só na pesquisa do Google (0 a 1). */
  search?: { share: number; lostBudget: number; lostRank: number } | null;
}

export interface SearchShare {
  /** Parte das buscas possíveis em que a campanha apareceu, em %. */
  share: number;
  /** Parte perdida por falta de verba, em %. */
  lostBudget: number;
  /** Parte perdida por classificação do anúncio (lance e qualidade), em %. */
  lostRank: number;
}

/**
 * Parcela de impressões na pesquisa num período. Cada dia pesa pelas buscas
 * em que dava para aparecer (impressões ÷ parcela), não igual aos outros.
 */
export function searchShare(days: DailyMetrics[], window: DateWindow): SearchShare | null {
  let eligible = 0;
  let shown = 0;
  let budget = 0;
  let rank = 0;
  for (const d of days) {
    if (d.date < window.since || d.date > window.until || !d.search || d.search.share <= 0) continue;
    const n = d.impressions / d.search.share;
    eligible += n;
    shown += d.impressions;
    budget += n * d.search.lostBudget;
    rank += n * d.search.lostRank;
  }
  if (eligible <= 0) return null;
  const pct = (v: number) => Math.min(100, (v / eligible) * 100);
  return { share: pct(shown), lostBudget: pct(budget), lostRank: pct(rank) };
}

/** Somas de um período e as taxas calculadas das somas (nunca média de taxas). Divisão por zero vira nulo. */
export interface MetricTotals {
  spend: number;
  impressions: number;
  clicks: number;
  linkClicks: number;
  landingPageViews: number;
  results: number;
  conversionValue: number;
  video3s: number;
  thruplays: number;
  /** Dias com linha no período. */
  daysWithData: number;
  /** Custo por resultado (CPL quando o resultado é lead). */
  cpa: number | null;
  /** Custo por clique no link. */
  cpc: number | null;
  cpm: number | null;
  /** Cliques no link ÷ impressões, em % (1,5 = 1,5%). */
  ctr: number | null;
  roas: number | null;
  /** Resultados ÷ cliques no link, em %. */
  conversionRate: number | null;
}

export function ratio(numerator: number, denominator: number): number | null {
  return denominator > 0 && Number.isFinite(numerator) ? numerator / denominator : null;
}

const cents = (v: number) => Math.round(v * 100) / 100;

export function sumDays(days: DailyMetrics[], window?: DateWindow): MetricTotals {
  const t = {
    spend: 0,
    impressions: 0,
    clicks: 0,
    linkClicks: 0,
    landingPageViews: 0,
    results: 0,
    conversionValue: 0,
    video3s: 0,
    thruplays: 0,
  };
  let daysWithData = 0;
  for (const d of days) {
    if (window && (d.date < window.since || d.date > window.until)) continue;
    daysWithData++;
    for (const k of Object.keys(t) as Array<keyof typeof t>) t[k] += d[k];
  }
  // Centavos exatos: a soma de decimais em ponto flutuante deixa resíduo.
  t.spend = cents(t.spend);
  t.conversionValue = cents(t.conversionValue);
  t.results = Math.round(t.results * 1000) / 1000;
  const perCent = (a: number, b: number) => {
    const r = ratio(a, b);
    return r === null ? null : r * 100;
  };
  const perMille = ratio(t.spend, t.impressions);
  return {
    ...t,
    daysWithData,
    cpa: ratio(t.spend, t.results),
    cpc: ratio(t.spend, t.linkClicks),
    cpm: perMille === null ? null : perMille * 1000,
    ctr: perCent(t.linkClicks, t.impressions),
    roas: ratio(t.conversionValue, t.spend),
    conversionRate: perCent(t.results, t.linkClicks),
  };
}

/** Junta linhas do mesmo dia (várias campanhas → conta). O alcance fica zerado: pessoas se repetem. */
export function mergeByDay(rows: DailyMetrics[]): DailyMetrics[] {
  const byDate = new Map<string, DailyMetrics>();
  for (const r of rows) {
    const d = byDate.get(r.date);
    if (!d) {
      byDate.set(r.date, { ...r, reach: 0 });
      continue;
    }
    d.spend += r.spend;
    d.impressions += r.impressions;
    d.clicks += r.clicks;
    d.linkClicks += r.linkClicks;
    d.landingPageViews += r.landingPageViews;
    d.results += r.results;
    d.conversionValue += r.conversionValue;
    d.video3s += r.video3s;
    d.thruplays += r.thruplays;
  }
  return [...byDate.values()].sort((a, b) => (a.date < b.date ? -1 : 1));
}

/** Variação em % de `reference` para `current` (30 = 30% maior). */
export function changePct(current: number | null, reference: number | null): number | null {
  if (current === null || reference === null || reference === 0) return null;
  return ((current - reference) / Math.abs(reference)) * 100;
}
