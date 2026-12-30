import { addDays, windowEnding, type DateWindow } from "./dates";
import { ratio, sumDays, type DailyMetrics } from "./metrics";

/** Dias comparados antes e depois de uma mudança. */
export const IMPACT_DAYS = 7;

export interface ImpactSide {
  window: DateWindow;
  spendPerDay: number;
  resultsPerDay: number;
  costPerResult: number | null;
}

export interface Impact {
  before: ImpactSide;
  /** Nulo até o primeiro dia completo depois da mudança. */
  after: ImpactSide | null;
}

function side(days: DailyMetrics[], window: DateWindow): ImpactSide {
  const t = sumDays(days, window);
  return {
    window,
    spendPerDay: t.spend / window.days,
    resultsPerDay: t.results / window.days,
    costPerResult: ratio(t.spend, t.results),
  };
}

/** Os 7 dias antes contra até 7 dias completos depois. O dia da mudança fica fora: teve um pouco de cada. */
export function impactOf(days: DailyMetrics[], changedOn: string, today: string): Impact {
  const last = addDays(changedOn, IMPACT_DAYS);
  const until = last < today ? last : addDays(today, -1);
  const count = Math.round((Date.parse(until) - Date.parse(changedOn)) / 86_400_000);
  return {
    before: side(days, windowEnding(addDays(changedOn, -1), IMPACT_DAYS)),
    after: count > 0 ? side(days, windowEnding(until, count)) : null,
  };
}
