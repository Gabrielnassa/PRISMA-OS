/** Etapas do funil e a regra dos horários de cada uma. */
export const LEAD_STAGES = ["lead", "mql", "sql", "cliente", "perdido"] as const;
export type LeadStage = (typeof LEAD_STAGES)[number];

export const STAGE_LABELS: Record<LeadStage, string> = {
  lead: "Lead",
  mql: "MQL",
  sql: "SQL",
  cliente: "Cliente",
  perdido: "Perdido",
};

export const isLeadStage = (v: unknown): v is LeadStage => (LEAD_STAGES as readonly unknown[]).includes(v);

export interface StageTimes {
  mqlAt: Date | null;
  sqlAt: Date | null;
  customerAt: Date | null;
  lostAt: Date | null;
}

const ORDER = { lead: 0, mql: 1, sql: 2, cliente: 3 } as const;

/**
 * Horários depois de mover o lead para `to`:
 * - avançar preenche as etapas puladas com o mesmo horário (quem vira cliente
 *   passou por MQL e SQL), sem mexer nas que já tinham;
 * - voltar apaga as etapas seguintes (foi correção, não conversão);
 * - perder guarda até onde o lead chegou; reabrir limpa a perda.
 */
export function stageTimes(current: StageTimes, to: LeadStage, at: Date): StageTimes {
  if (to === "perdido") return { ...current, lostAt: at };
  const level = ORDER[to];
  const reached = (n: number, prev: Date | null) => (level >= n ? (prev ?? at) : null);
  return {
    mqlAt: reached(1, current.mqlAt),
    sqlAt: reached(2, current.sqlAt),
    customerAt: reached(3, current.customerAt),
    lostAt: null,
  };
}
