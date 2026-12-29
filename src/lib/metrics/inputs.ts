/**
 * Dados que entram nas métricas de um mês (ou de um período). `null` quer
 * dizer "não informado", que é diferente de zero: a métrica fica em branco e
 * diz o que falta, em vez de assumir um valor.
 */
export const INPUT_LABELS = {
  impressions: "impressões",
  clicks: "cliques",
  conversions: "conversões",
  adSpend: "investimento em anúncios",
  adRevenue: "receita vinda dos anúncios",
  teamCost: "custo de equipe",
  toolsCost: "custo de ferramentas",
  agencyFee: "honorários da agência",
  salesCost: "custo de vendas",
  revenue: "receita",
  grossMarginPct: "margem bruta",
  newCustomers: "novos clientes",
  activeCustomersStart: "clientes ativos no início do mês",
  activeCustomersEnd: "clientes ativos no fim do mês",
  cancelledCustomers: "cancelamentos",
  mrr: "receita recorrente (MRR)",
  leads: "leads",
  paidLeads: "leads vindos de anúncio",
  mqls: "leads que chegaram a MQL",
  sqls: "leads que chegaram a SQL",
  wonLeads: "leads que viraram clientes",
  pageVisits: "visitas nas páginas de destino",
  pageLeads: "leads das páginas de destino",
  promoters: "promotores",
  passives: "neutros",
  detractors: "detratores",
} as const;

export type InputKey = keyof typeof INPUT_LABELS;
export type MetricInputs = Partial<Record<InputKey, number | null>>;

/** Valores de estoque: no período vale o do último mês, não a soma. */
const SNAPSHOT: ReadonlySet<InputKey> = new Set(["mrr", "activeCustomersEnd"]);

const known = (v: number | null | undefined): v is number => typeof v === "number" && Number.isFinite(v);

/** Clientes no fim do mês = início − cancelamentos + novos. */
const END_FROM = ["activeCustomersStart", "cancelledCustomers", "newCustomers"] as const satisfies readonly InputKey[];

/** Completa o que sai dos outros dados (clientes ativos no fim do mês). */
export function derive(inputs: MetricInputs): MetricInputs {
  const { activeCustomersStart: start, cancelledCustomers: cancelled, newCustomers: added } = inputs;
  if (known(inputs.activeCustomersEnd) || !known(start) || !known(cancelled) || !known(added)) return inputs;
  return { ...inputs, activeCustomersEnd: start - cancelled + added };
}

/** Dados presentes e válidos, prontos para o cálculo, ou a lista do que falta (só campos que a pessoa informa). */
export function pick<K extends InputKey>(
  inputs: MetricInputs,
  keys: readonly K[],
): { ok: true; values: Record<K, number> } | { ok: false; missing: InputKey[] } {
  const absent = (k: InputKey) => !known(inputs[k]);
  const missing = keys
    .filter(absent)
    .flatMap((k): InputKey[] => (k === "activeCustomersEnd" ? END_FROM.filter(absent) : [k]));
  if (missing.length) return { ok: false, missing: [...new Set(missing)] };
  return { ok: true, values: Object.fromEntries(keys.map((k) => [k, inputs[k]])) as Record<K, number> };
}

/**
 * Soma várias linhas já completas para os campos pedidos. A margem é ponderada
 * pela receita (somar lucro bruto e dividir pela receita somada). Entre meses,
 * MRR e clientes no fim do mês ficam com o último valor; entre clientes, somam.
 * `rows` vem em ordem cronológica quando `over` é "months".
 */
export function sumInputs(
  rows: MetricInputs[],
  keys: readonly InputKey[],
  over: "months" | "clients",
): Partial<Record<InputKey, number>> {
  const out: Partial<Record<InputKey, number>> = {};
  for (const k of keys) {
    if (k === "grossMarginPct") continue;
    if (over === "months" && SNAPSHOT.has(k)) out[k] = rows.at(-1)?.[k] ?? undefined;
    else out[k] = rows.reduce((total, r) => total + (r[k] ?? 0), 0);
  }
  if (keys.includes("grossMarginPct")) {
    const revenue = rows.reduce((t, r) => t + (r.revenue ?? 0), 0);
    // Sem a receita de todas as linhas não há peso: vale a média simples.
    const weighted = revenue > 0 && rows.every((r) => known(r.revenue));
    out.grossMarginPct = weighted
      ? rows.reduce((t, r) => t + (r.revenue ?? 0) * (r.grossMarginPct ?? 0), 0) / revenue
      : rows.reduce((t, r) => t + (r.grossMarginPct ?? 0), 0) / Math.max(1, rows.length);
  }
  return out;
}
