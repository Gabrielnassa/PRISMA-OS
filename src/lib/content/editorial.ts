/** Formatos de uma linha editorial: os do motor de layout e vídeo (feito fora do sistema por enquanto). */
export const EDITORIAL_FORMATS = ["post", "carousel", "story", "video"] as const;
export type EditorialFormat = (typeof EDITORIAL_FORMATS)[number];
export const EDITORIAL_FORMAT_LABELS: Record<EditorialFormat, string> = {
  post: "Post",
  carousel: "Carrossel",
  story: "Story",
  video: "Vídeo",
};

/** Singular e plural de cada formato, para contagens. */
export const FORMAT_WORDS: Record<EditorialFormat, [string, string]> = {
  post: ["post", "posts"],
  carousel: ["carrossel", "carrosséis"],
  story: ["story", "stories"],
  video: ["vídeo", "vídeos"],
};

/** "2026-11" → "Novembro de 2026". */
export function monthLabel(month: string): string {
  const [y, m] = month.split("-").map(Number) as [number, number];
  const label = new Intl.DateTimeFormat("pt-BR", { month: "long", year: "numeric", timeZone: "UTC" }).format(
    new Date(Date.UTC(y, m - 1, 15)),
  );
  return label.charAt(0).toUpperCase() + label.slice(1);
}

export const BLANK_TITLE = "Pauta a definir";
export const MIN_BRIEF = 10;

/** O que falta para a pauta virar peça; nulo quando está completa ou não vira peça (vídeo). */
export function missingInItem(i: {
  status: string;
  format: EditorialFormat;
  title: string;
  brief: string;
}): string | null {
  if (i.status !== "planned" || i.format === "video") return null;
  const title = i.title === BLANK_TITLE;
  const brief = i.brief.trim().length < MIN_BRIEF;
  if (!title && !brief) return null;
  const text = `briefing (mínimo de ${MIN_BRIEF} caracteres)`;
  return `Falta ${title && brief ? `título e ${text}` : title ? "título" : text}`;
}
