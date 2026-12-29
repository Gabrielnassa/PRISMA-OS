import { addDays, daysInMonth, windowEnding, type DateWindow } from "./dates";
import { ratio, sumDays, type DailyMetrics } from "./metrics";

/** Ritmo da verba do mês: gasto até ontem, esperado até ontem e a projeção para o fim do mês. */
export interface Pacing {
  month: string;
  monthlyBudget: number;
  spent: number;
  /** Verba do mês dividida igualmente pelos dias completos. */
  expected: number;
  projected: number | null;
  /** Projeção em relação à verba, em % (100 = no ritmo). */
  projectedPct: number | null;
  /** Verba por dia para fechar o mês no valor combinado. */
  dailyToTarget: number | null;
  daysElapsed: number;
  daysTotal: number;
  window: DateWindow | null;
  status: "over" | "under" | "ok" | "no_data";
}

export function monthPacing(o: {
  today: string;
  monthlyBudget: number;
  days: DailyMetrics[];
  tolerancePct: number;
}): Pacing {
  const month = o.today.slice(0, 7);
  const total = daysInMonth(o.today);
  const elapsed = Number(o.today.slice(8, 10)) - 1;
  const base = { month, monthlyBudget: o.monthlyBudget, daysElapsed: elapsed, daysTotal: total };
  if (elapsed === 0) {
    return {
      ...base,
      spent: 0,
      expected: 0,
      projected: null,
      projectedPct: null,
      dailyToTarget: ratio(o.monthlyBudget, total),
      window: null,
      status: "no_data",
    };
  }
  const yesterday = addDays(o.today, -1);
  const window = windowEnding(yesterday, elapsed);
  const spent = sumDays(o.days, window).spend;
  // A projeção usa os últimos 7 dias completos (dentro do mês): reflete a verba de agora, não a do começo do mês.
  const recent = windowEnding(yesterday, Math.min(7, elapsed));
  const perDay = sumDays(o.days, recent).spend / recent.days;
  const left = total - elapsed;
  const projected = spent + perDay * left;
  const projectedPct = (projected / o.monthlyBudget) * 100;
  return {
    ...base,
    spent,
    expected: (o.monthlyBudget / total) * elapsed,
    projected,
    projectedPct,
    dailyToTarget: Math.max(0, o.monthlyBudget - spent) / left,
    window,
    status: projectedPct > 100 + o.tolerancePct ? "over" : projectedPct < 100 - o.tolerancePct ? "under" : "ok",
  };
}
