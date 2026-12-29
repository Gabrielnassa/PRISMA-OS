/** De onde o lead veio. Os três primeiros são mídia paga e entram no CPL. */
export const LEAD_SOURCES = [
  "meta_ads",
  "google_ads",
  "other_ads",
  "seo",
  "social",
  "referral",
  "pr",
  "ugc",
  "email",
  "direct",
  "other",
] as const;
export type LeadSource = (typeof LEAD_SOURCES)[number];

export const PAID_SOURCES = ["meta_ads", "google_ads", "other_ads"] as const satisfies readonly LeadSource[];

export const SOURCE_LABELS: Record<LeadSource, string> = {
  meta_ads: "Anúncio na Meta",
  google_ads: "Anúncio no Google (SEM)",
  other_ads: "Outro anúncio",
  seo: "Busca orgânica (SEO)",
  social: "Redes sociais (orgânico)",
  referral: "Indicação",
  pr: "Imprensa (PR)",
  ugc: "Conteúdo de cliente (UGC)",
  email: "E-mail ou WhatsApp",
  direct: "Direto",
  other: "Outra",
};

export const isLeadSource = (v: unknown): v is LeadSource => (LEAD_SOURCES as readonly unknown[]).includes(v);

const PAID = /^(cpc|ppc|cpm|cpa|cpv|paid|pago|ads?|anuncios?|display|paid[-_ ]?(social|search|media)|midia[-_ ]?paga)$/;
const META = /^(facebook|fb|instagram|ig|meta|an|msg|messenger|threads|audience[-_ ]?network)$/;
const SOCIAL = /^(facebook|fb|instagram|ig|meta|threads|tiktok|youtube|linkedin|twitter|x|pinterest|kwai)$/;
const SEARCH = /^(google|bing|yahoo|duckduckgo|ecosia)$/;

const norm = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").trim().toLowerCase();

/** Origem a partir dos UTMs do link (utm_source e utm_medium). Sem UTM, acesso direto. */
export function sourceFromUtm(utmSource: string, utmMedium: string): LeadSource {
  const s = norm(utmSource);
  const m = norm(utmMedium);
  if (!s && !m) return "direct";
  if (PAID.test(m)) return META.test(s) ? "meta_ads" : SEARCH.test(s) || s === "youtube" ? "google_ads" : "other_ads";
  if (/^(email|e-mail|newsletter|whatsapp|sms)$/.test(m) || /^(email|newsletter|whatsapp|wpp)$/.test(s)) return "email";
  if (/^(referral|indicacao)$/.test(m) || s === "indicacao") return "referral";
  if (/^(pr|imprensa|press|influencer|influenciador)$/.test(m)) return "pr";
  if (m === "ugc") return "ugc";
  if (SEARCH.test(s)) return "seo";
  if (SOCIAL.test(s) || /^(social|organic[-_ ]?social|bio|stories|story|post|reels)$/.test(m)) return "social";
  return "other";
}
