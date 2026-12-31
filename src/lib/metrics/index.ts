/**
 * Métricas de marketing do PRISMA OS: definição única (sigla, nome, fórmula,
 * leitura) e cálculo puro, usados pelas telas, pelo glossário e por outros
 * módulos. Regras:
 * - dado ausente ou divisor zero devolve `null` com o motivo, nunca zero,
 *   Infinity ou NaN;
 * - agregados somam os dados e só depois dividem (nunca média de médias), e
 *   só entram as linhas que têm todos os dados daquela métrica.
 */
import { derive, INPUT_LABELS, pick, sumInputs, type InputKey, type MetricInputs } from "./inputs";
import { METRICS, type MetricId, type Reading } from "./definitions";

export { INPUT_LABELS, type InputKey, type MetricInputs } from "./inputs";
export {
  METRICS,
  METRIC_GROUP_LABELS,
  METRIC_IDS,
  isMetricId,
  type MetricDefinition,
  type MetricGroup,
  type MetricId,
} from "./definitions";
export { formatChange, formatMetric } from "./format";

export type MetricResult =
  | { value: number; reason: null; missing: [] }
  /** `missing` traz os dados não informados; vazio quando o motivo é outro (ex.: divisor zero). */
  | { value: null; reason: string; missing: InputKey[] };

const list = new Intl.ListFormat("pt-BR", { type: "conjunction" });

function run(id: MetricId, values: Partial<Record<InputKey, number>>): MetricResult {
  const r = METRICS[id].calc(values as Record<InputKey, number>);
  if (typeof r === "string") return { value: null, reason: r, missing: [] };
  if (!Number.isFinite(r)) return { value: null, reason: "Os dados informados não permitem o cálculo.", missing: [] };
  return { value: r === 0 ? 0 : r, reason: null, missing: [] };
}

export function computeMetric(id: MetricId, inputs: MetricInputs): MetricResult {
  const p = pick(derive(inputs), METRICS[id].inputs);
  if (!p.ok)
    return {
      value: null,
      reason: `Falta informar: ${list.format(p.missing.map((k) => INPUT_LABELS[k]))}.`,
      missing: p.missing,
    };
  return run(id, p.values);
}

export type AggregateResult = MetricResult & {
  /** Linhas com todos os dados da métrica, de quantas havia. */
  used: number;
  total: number;
};

/**
 * Métrica de um período (`over: "months"`, linhas em ordem cronológica) ou de
 * vários clientes no mesmo mês (`over: "clients"`): soma e depois divide.
 */
export function aggregateMetric(id: MetricId, raw: MetricInputs[], over: "months" | "clients"): AggregateResult {
  const rows = raw.map(derive);
  const def = METRICS[id];
  const total = rows.length;
  if (over === "clients" && !def.acrossClients)
    return { value: null, reason: "Não se soma entre clientes diferentes.", missing: [], used: 0, total };
  const complete = rows.filter((r) => pick(r, def.inputs).ok);
  if (complete.length === 0) {
    const missing = [
      ...new Set(
        rows.flatMap((r) => {
          const p = pick(r, def.inputs);
          return p.ok ? [] : p.missing;
        }),
      ),
    ];
    return {
      value: null,
      reason: missing.length
        ? `Falta informar: ${list.format(missing.map((k) => INPUT_LABELS[k]))}.`
        : "Sem dados no período.",
      missing,
      used: 0,
      total,
    };
  }
  return { ...run(id, sumInputs(complete, def.inputs, over)), used: complete.length, total };
}

/** Leitura em palavras (regra prática), quando a métrica tem uma. */
export function interpretMetric(id: MetricId, value: number | null): Reading | null {
  if (value === null || !Number.isFinite(value)) return null;
  return METRICS[id].read?.(value) ?? null;
}

export interface MetricChange {
  /** `relative`: variação sobre o mês anterior (0,1 = +10%). `points`: diferença em pontos. */
  kind: "relative" | "points";
  delta: number;
  direction: "better" | "worse" | "same";
}

/**
 * Mudança contra o mês anterior. Percentuais e NPS mudam em pontos; dinheiro e
 * razões, em proporção. Sem base anterior positiva não há proporção: `null`.
 */
export function metricChange(id: MetricId, current: number | null, previous: number | null): MetricChange | null {
  if (current === null || previous === null) return null;
  const { unit, better } = METRICS[id];
  const diff = current - previous;
  const direction = diff === 0 ? "same" : diff > 0 === (better === "higher") ? "better" : "worse";
  if (unit === "pct" || unit === "nps") return { kind: "points", delta: unit === "pct" ? diff * 100 : diff, direction };
  if (previous <= 0) return null;
  return { kind: "relative", delta: diff / previous, direction };
}
