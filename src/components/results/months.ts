/** "2026-12" vira "dez/26". */
export function shortMonth(month: string): string {
  const [y, m] = month.split("-").map(Number);
  const name = new Intl.DateTimeFormat("pt-BR", { month: "short", timeZone: "UTC" })
    .format(new Date(Date.UTC(y!, m! - 1, 1)))
    .replace(".", "");
  return `${name}/${String(y).slice(2)}`;
}

export const isMonth = (v: string | undefined): v is string => /^\d{4}-(0[1-9]|1[0-2])$/.test(v ?? "");

/** Quantos meses mostrar, dentre as opções da tela. */
export const MONTH_SPANS = [3, 6, 12] as const;
export const monthSpan = (v: string | undefined): number => MONTH_SPANS.find((n) => String(n) === v) ?? 6;
