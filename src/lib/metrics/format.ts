import { METRICS, type MetricId } from "./definitions";
import type { MetricChange } from "./index";

const nf = (o: Intl.NumberFormatOptions) => new Intl.NumberFormat("pt-BR", o);
const brl = nf({ style: "currency", currency: "BRL" });
const brlWhole = nf({ style: "currency", currency: "BRL", maximumFractionDigits: 0 });
const pct = nf({ style: "percent", minimumFractionDigits: 1, maximumFractionDigits: 1 });
const ratio = nf({ minimumFractionDigits: 1, maximumFractionDigits: 2 });
const whole = nf({ maximumFractionDigits: 0 });
const signed = nf({ signDisplay: "exceptZero", maximumFractionDigits: 1 });
const signedPct = nf({ style: "percent", signDisplay: "exceptZero", maximumFractionDigits: 1 });

/** Valor na unidade da métrica; "—" quando não há valor. Dinheiro a partir de mil sai sem centavos. */
export function formatMetric(id: MetricId, value: number | null): string {
  if (value === null || !Number.isFinite(value)) return "—";
  switch (METRICS[id].unit) {
    case "brl":
      return (Math.abs(value) >= 1000 ? brlWhole : brl).format(value);
    case "pct":
      return pct.format(value);
    case "ratio":
      return `${ratio.format(value)}x`;
    case "nps":
      return whole.format(value);
  }
}

/** "+12,5%" (proporção), "+2,1 p.p." (percentual) ou "+5 pts" (NPS). */
export function formatChange(id: MetricId, change: MetricChange | null): string {
  if (!change) return "";
  if (change.kind === "relative") return signedPct.format(change.delta);
  return `${signed.format(change.delta)} ${METRICS[id].unit === "nps" ? "pts" : "p.p."}`;
}
