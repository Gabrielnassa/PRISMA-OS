/** Números na tela e nos textos do diagnóstico: português do Brasil, na moeda da conta. */

const EMPTY = "—";

export function formatMoney(v: number | null | undefined, currency: string): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return EMPTY;
  try {
    // O espaço não separável do Intl vira espaço comum: os textos são comparados e enviados à IA.
    return new Intl.NumberFormat("pt-BR", { style: "currency", currency }).format(v).replace(/[\u00a0\u202f]/g, " ");
  } catch {
    return `${currency} ${formatDecimal(v, 2)}`;
  }
}

export function formatDecimal(v: number | null | undefined, digits = 1): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return EMPTY;
  return new Intl.NumberFormat("pt-BR", { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(v);
}

export function formatCount(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return EMPTY;
  return new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 1 }).format(v);
}

export function formatPercent(v: number | null | undefined, digits = 0): string {
  return v === null || v === undefined || !Number.isFinite(v) ? EMPTY : `${formatDecimal(v, digits)}%`;
}

/** Variação com sinal: "+12%", "-8%". */
export function formatChange(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return EMPTY;
  const r = Math.round(v);
  return r === 0 ? "0%" : `${r > 0 ? "+" : "-"}${new Intl.NumberFormat("pt-BR").format(Math.abs(r))}%`;
}

export function formatRoas(v: number | null | undefined): string {
  return v === null || v === undefined || !Number.isFinite(v) ? EMPTY : `${formatDecimal(v, 2)}x`;
}
