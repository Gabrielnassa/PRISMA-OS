import type { Tone } from "@/components/ui";
import type { LeadStage } from "@/lib/leads/stages";

export const STAGE_TONES: Record<LeadStage, Tone> = {
  lead: "neutral",
  mql: "neutral",
  sql: "accent",
  cliente: "success",
  perdido: "neutral",
};

/** A partir daqui, um lead em aberto na mesma etapa aparece como parado. */
export const STALE_DAYS = 7;

export const daysSince = (iso: string): number =>
  Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 86_400_000));

/** "3 dias", "1,5 dia", "menos de 1 dia". */
export function formatDays(days: number): string {
  if (days < 1) return "< 1 dia";
  const v = days < 10 ? Math.round(days * 10) / 10 : Math.round(days);
  return `${v.toLocaleString("pt-BR")} ${v < 2 ? "dia" : "dias"}`;
}

const brl = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });
export const formatMoney = (v: number | null): string => (v === null ? "—" : brl.format(v));
