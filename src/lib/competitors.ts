/** Comparação com os concorrentes: ritmo de posts e resposta do público nos últimos 30 dias. */
export const COMPARE_DAYS = 30;

export interface PostNumbers {
  postedAt: string;
  /** Nulo quando o perfil esconde as curtidas: o post conta no ritmo, não na média. */
  interactions: number | null;
}

export interface Pace {
  posts: number;
  /** Posts por semana, com uma casa. */
  perWeek: number;
  averageInteractions: number | null;
}

export function pace(posts: PostNumbers[], now: Date): Pace {
  const since = now.getTime() - COMPARE_DAYS * 86_400_000;
  const recent = posts.filter((p) => new Date(p.postedAt).getTime() >= since);
  const counted = recent.flatMap((p) => (p.interactions === null ? [] : p.interactions));
  return {
    posts: recent.length,
    perWeek: Math.round((recent.length / COMPARE_DAYS) * 70) / 10,
    averageInteractions: counted.length ? Math.round(counted.reduce((a, b) => a + b, 0) / counted.length) : null,
  };
}

/** Busca pelo nome na Biblioteca de Anúncios da Meta: anúncios no ar, no Brasil. */
export function adLibraryUrl(name: string): string {
  const q = new URLSearchParams({
    active_status: "active",
    ad_type: "all",
    country: "BR",
    q: name,
    search_type: "keyword_unordered",
  });
  return `https://www.facebook.com/ads/library/?${q}`;
}

export const POST_KINDS: Record<string, string> = {
  IMAGE: "Imagem",
  CAROUSEL_ALBUM: "Carrossel",
  VIDEO: "Vídeo",
  REELS: "Reels",
};
