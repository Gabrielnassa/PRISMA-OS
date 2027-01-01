import type { AiId } from "./ai-catalog";

/** Criativos de anúncio: situações, formatos e modelos de imagem e vídeo (servidor e navegador). */
export const CREATIVE_STATUSES = ["draft", "approved", "discarded"] as const;
export type CreativeStatus = (typeof CREATIVE_STATUSES)[number];
export const CREATIVE_STATUS_LABELS: Record<CreativeStatus, string> = {
  draft: "Rascunho",
  approved: "Aprovado",
  discarded: "Descartado",
};

export const RATIOS = ["4:5", "1:1", "9:16"] as const;
export type Ratio = (typeof RATIOS)[number];
export const RATIO_LABELS: Record<Ratio, string> = {
  "4:5": "Feed (4:5)",
  "1:1": "Quadrado (1:1)",
  "9:16": "Stories e Reels (9:16)",
};

/** Durações do vídeo, em segundos (a API aceita de 3 a 15). */
export const VIDEO_SECONDS = [5, 8, 12] as const;

export interface ImageModel {
  provider: Extract<AiId, "gemini" | "openai">;
  model: string;
  label: string;
  /** Custo aproximado de uma imagem no tamanho usado aqui, em dólar. */
  usdEach: number;
}

/** Em ordem de preferência entre as IAs conectadas. */
export const IMAGE_MODELS: readonly ImageModel[] = [
  { provider: "gemini", model: "gemini-nano-banana-3", label: "Gemini, Nano Banana 3", usdEach: 0.05 },
  { provider: "openai", model: "gpt-image-2.6-flare", label: "ChatGPT, GPT Image 2.6", usdEach: 0.05 },
];

export const VIDEO_MODEL = {
  provider: "gemini" as const,
  model: "gemini-omni-1.2-flash",
  label: "Gemini Omni 1.2",
  /** 5.792 tokens por segundo em 720p, a US$ 12 por milhão. */
  tokensPerSecond: 5792,
  usdPerSecond: 0.0695,
};

/** Marca, no lugar do modelo, a imagem que veio da biblioteca do cliente. */
export const LIBRARY_MODEL = "biblioteca";

/** Depois disso, o celular esconde o resto do texto atrás do "ver mais" (aproximado). */
export const TEXT_FOLD = 125;

/** Limites recomendados para o texto aparecer inteiro no anúncio. */
export const TEXT_LIMITS = { headline: 40, primaryText: 500, description: 30 } as const;

const usd = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "USD", minimumFractionDigits: 2 });
export const formatEstimate = (value: number): string => `cerca de ${usd.format(value)}`;
