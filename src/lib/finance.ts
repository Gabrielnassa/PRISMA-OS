/** Datas em "AAAA-MM-DD" e meses em "AAAA-MM"; valores em reais. */
export type ChargeState = "paga" | "cancelada" | "vencida" | "hoje" | "aberta";

export const CHARGE_LABELS: Record<ChargeState, string> = {
  paga: "Paga",
  cancelada: "Cancelada",
  vencida: "Vencida",
  hoje: "Vence hoje",
  aberta: "A vencer",
};
export const CHARGE_TONES: Record<ChargeState, "neutral" | "success" | "warning" | "danger"> = {
  paga: "success",
  cancelada: "neutral",
  vencida: "danger",
  hoje: "warning",
  aberta: "neutral",
};

/** Vencimento no mês; dia 31 em mês mais curto vira o último dia. */
export function dueDate(month: string, day: number): string {
  const [y, m] = month.split("-").map(Number) as [number, number];
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return `${month}-${String(Math.min(day, last)).padStart(2, "0")}`;
}

/** Vencimento da mensalidade do mês, ou nulo quando o contrato não cobre esse dia. */
export function contractDue(
  c: { dueDay: number; startsOn: string; endsOn: string | null },
  month: string,
): string | null {
  const due = dueDate(month, c.dueDay);
  return due < c.startsOn || (c.endsOn !== null && due > c.endsOn) ? null : due;
}

export function chargeState(
  c: { dueOn: string; paidOn: string | null; cancelled: boolean },
  today: string,
): ChargeState {
  if (c.cancelled) return "cancelada";
  if (c.paidOn) return "paga";
  return c.dueOn < today ? "vencida" : c.dueOn === today ? "hoje" : "aberta";
}

export const formatBrl = (v: number) => v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

/** Parte da receita que sobra, em %. Sem receita, não há margem. */
export const marginPct = (revenue: number, cost: number): number | null =>
  revenue > 0 ? Math.round(((revenue - cost) / revenue) * 100) : null;
