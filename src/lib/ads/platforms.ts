/** Plataformas de anúncios lidas pelo PRISMA e como cada uma aparece nas frases. */

export const AD_PLATFORMS = ["meta", "google", "tiktok"] as const;
export type AdPlatform = (typeof AD_PLATFORMS)[number];

export interface PlatformInfo {
  /** Nome do produto de anúncios. */
  name: string;
  /** Com artigo, para começar ou continuar frases: "a Meta", "o Google". */
  the: string;
  /** "da Meta", "do Google". */
  of: string;
  /** "na Meta", "no Google". */
  in: string;
  /** Onde a pessoa mexe na campanha. */
  manager: string;
  /** Nome do nível entre a campanha e o anúncio. */
  group: { one: string; many: string };
  /** O que registra as conversões no site do cliente. */
  tracking: string;
}

const GROUP = { one: "grupo de anúncios", many: "grupos de anúncios" };

export const PLATFORM_INFO: Record<AdPlatform, PlatformInfo> = {
  meta: {
    name: "Meta Ads",
    the: "a Meta",
    of: "da Meta",
    in: "na Meta",
    manager: "o Gerenciador de Anúncios",
    group: { one: "conjunto", many: "conjuntos" },
    tracking: "o pixel",
  },
  google: {
    name: "Google Ads",
    the: "o Google",
    of: "do Google",
    in: "no Google",
    manager: "o Google Ads",
    group: GROUP,
    tracking: "a tag de conversão do Google",
  },
  tiktok: {
    name: "TikTok Ads",
    the: "o TikTok",
    of: "do TikTok",
    in: "no TikTok",
    manager: "o Gerenciador de Anúncios do TikTok",
    group: GROUP,
    tracking: "o pixel do TikTok",
  },
};

export function isAdPlatform(v: unknown): v is AdPlatform {
  return typeof v === "string" && (AD_PLATFORMS as readonly string[]).includes(v);
}

export const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
