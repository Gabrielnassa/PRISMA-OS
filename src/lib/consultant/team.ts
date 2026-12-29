import type { Area, Tone } from "./findings";

/** Observação escrita por IA. Mesma régua das regras: o que é, por quê e o que fazer. */
export interface Point {
  tone: Tone;
  area: Area;
  title: string;
  reason: string;
  action: string;
}

export const SPECIALISTS = ["strategy", "creative", "traffic", "funnel"] as const;
export type SpecialistId = (typeof SPECIALISTS)[number];
export const SPECIALIST_NAMES: Record<SpecialistId, string> = {
  strategy: "Estratégia e calendário",
  creative: "Criativo e texto",
  traffic: "Tráfego pago",
  funnel: "Funil e vendas",
};

export interface AnswerBody {
  points: Point[];
  /** Perguntas que a pessoa pode fazer em seguida. */
  followUps: string[];
  model: string;
  isDemo: boolean;
  /** Números escritos pela IA que não estão nos dados enviados. */
  unverified: string[];
}

export interface TeamBody extends AnswerBody {
  plan: Array<{ step: string; why: string }>;
  specialists: Array<{ id: SpecialistId; summary: string; points: Point[]; model: string }>;
  /** Especialistas que não entraram e o motivo. */
  skipped: Array<{ id: SpecialistId; why: string }>;
}

const NUMBER = /(?:R\$\s?)?\d+(?:[.,]\d+)*\s?(?:%|mil\b|x\b)?/gu;
const canon = (raw: string) => {
  const digits = raw.replace(/[^\d.,]/g, "").replace(/[.,]+$/, "");
  // Milhar com ponto e decimal com vírgula; "3.5" (ponto com 1 ou 2 casas) também é decimal.
  const n = /,\d+$/.test(digits)
    ? Number(digits.replace(/\./g, "").replace(",", "."))
    : /^\d+\.\d{1,2}$/.test(digits)
      ? Number(digits)
      : Number(digits.replace(/[.,]/g, ""));
  return Number.isFinite(n) ? n : null;
};

/**
 * Números que a IA escreveu e não aparecem nos dados que ela recebeu. Só
 * confere o que parece dado (dinheiro, porcentagem, decimal ou 100 em diante):
 * "teste 3 ganchos" é conselho, não medida. Anos ficam de fora.
 */
export function unverifiedNumbers(text: string, source: string): string[] {
  const known = new Set((source.match(NUMBER) ?? []).map(canon));
  const out = new Set<string>();
  for (const raw of text.match(NUMBER) ?? []) {
    const value = canon(raw);
    if (value === null || known.has(value)) continue;
    const measured = /R\$|%|mil|x$|,\d/.test(raw) || value >= 100;
    if (!measured || /^20[2-4]\d$/.test(raw.trim())) continue;
    out.add(raw.trim());
  }
  return [...out].slice(0, 8);
}
