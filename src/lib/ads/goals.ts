import { z } from "zod";
import type { ResultType } from "./results";

/** Regras do veredito. Cada cliente pode mudar; o que não mudar usa estes padrões. */
const rule = (min: number, max: number, def: number) => z.coerce.number().min(min).max(max).default(def);

export const ThresholdsSchema = z.object({
  windowDays: rule(3, 28, 7),
  baselineDays: rule(14, 60, 28),
  attentionPct: rule(5, 200, 30),
  minSpendMultiple: rule(1, 10, 2),
  minResults: rule(1, 100, 3),
  zeroResultMultiple: rule(1, 10, 2),
  worseningDays: rule(2, 7, 3),
  ctrDropPct: rule(5, 90, 25),
  minCtr: rule(0, 10, 0.5),
  conversionDropPct: rule(5, 90, 30),
  minClicks: rule(10, 1000, 50),
  frequencyRisePct: rule(5, 200, 15),
  minFrequency: rule(1, 20, 2),
  cpmRisePct: rule(5, 200, 25),
  pacingTolerancePct: rule(1, 50, 10),
  attributionLagDays: rule(0, 3, 1),
});
export type Thresholds = z.infer<typeof ThresholdsSchema>;
export const DEFAULT_THRESHOLDS: Thresholds = ThresholdsSchema.parse({});

/** Regras guardadas no banco → regras completas; um valor inválido volta ao padrão, sem derrubar as outras. */
export function resolveThresholds(saved: unknown): Thresholds {
  const out: Record<string, number> = { ...DEFAULT_THRESHOLDS };
  if (typeof saved !== "object" || saved === null) return DEFAULT_THRESHOLDS;
  for (const key of Object.keys(DEFAULT_THRESHOLDS) as Array<keyof Thresholds>) {
    const value = (saved as Record<string, unknown>)[key];
    if (value === undefined || value === null || value === "") continue;
    const parsed = ThresholdsSchema.shape[key].safeParse(value);
    if (parsed.success) out[key] = parsed.data;
  }
  return out as Thresholds;
}

export interface AdGoal {
  resultType: ResultType;
  currency: string;
  targetCostPerResult: number | null;
  targetRoas: number | null;
  monthlyBudget: number | null;
}

/** Campos do formulário, na ordem em que aparecem em "Regras do veredito". */
export const THRESHOLD_FIELDS: Array<{ key: keyof Thresholds; label: string; hint: string; step?: number }> = [
  { key: "windowDays", label: "Dias avaliados", hint: "Dias completos, sem contar hoje." },
  { key: "baselineDays", label: "Dias de histórico", hint: "Período anterior usado como comparação." },
  { key: "attentionPct", label: "Limite de atenção (%)", hint: "Acima da meta até aqui é atenção; depois, ruim." },
  { key: "minResults", label: "Resultados mínimos", hint: "Com menos, precisa do gasto mínimo para ter veredito." },
  { key: "minSpendMultiple", label: "Gasto mínimo (vezes a meta)", hint: "Gasto que já permite avaliar.", step: 0.5 },
  {
    key: "zeroResultMultiple",
    label: "Gasto sem resultado (vezes a meta)",
    hint: "A partir daqui, zero resultado é ruim.",
    step: 0.5,
  },
  { key: "worseningDays", label: "Dias seguidos piorando", hint: "Uma campanha boa passa para atenção." },
  { key: "ctrDropPct", label: "Queda de CTR (%)", hint: "Em relação ao histórico." },
  { key: "minCtr", label: "CTR mínimo (%)", hint: "Abaixo disso, aponta o criativo.", step: 0.1 },
  { key: "conversionDropPct", label: "Queda de conversão (%)", hint: "Cliques que deixam de virar resultado." },
  { key: "minClicks", label: "Cliques mínimos", hint: "Para avaliar a página ou o atendimento." },
  { key: "frequencyRisePct", label: "Alta de frequência (%)", hint: "Com CTR caindo, indica criativo cansado." },
  { key: "minFrequency", label: "Frequência mínima", hint: "Abaixo disso não há cansaço.", step: 0.1 },
  { key: "cpmRisePct", label: "Alta de CPM (%)", hint: "Aponta leilão ou público." },
  { key: "pacingTolerancePct", label: "Folga da verba (%)", hint: "Diferença aceita no ritmo do mês." },
  { key: "attributionLagDays", label: "Dias ainda em apuração", hint: "Conversões recentes que podem chegar depois." },
];
