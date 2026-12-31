/**
 * Número digitado em português ("1.234,56", "R$ 1.234", "12,5") ou com ponto
 * decimal ("1234.56"). Um ponto seguido de exatamente três dígitos é separador
 * de milhar. Vazio ou inválido devolve `null`; quem chama distingue os dois.
 */
export function parseDecimal(raw: string): number | null {
  const v = raw.replace(/^\s*R\$/i, "").replace(/[\s\u00a0%]/g, "");
  if (!/^-?[\d.,]+$/.test(v) || !/\d/.test(v)) return null;
  let n: string;
  if (v.includes(",") && v.includes(".")) {
    // O último separador é o decimal; o outro, de milhar.
    n = v.lastIndexOf(",") > v.lastIndexOf(".") ? v.replaceAll(".", "").replace(",", ".") : v.replaceAll(",", "");
  } else if (v.includes(",")) {
    n = v.replace(",", ".");
  } else {
    n = /^-?\d{1,3}(\.\d{3})+$/.test(v) ? v.replaceAll(".", "") : v;
  }
  const out = Number(n);
  return n !== "" && Number.isFinite(out) ? out : null;
}

/** Valor para reabrir num campo: "1234,56". */
export function decimalField(v: number | null | undefined): string {
  return v === null || v === undefined ? "" : String(v).replace(".", ",");
}
