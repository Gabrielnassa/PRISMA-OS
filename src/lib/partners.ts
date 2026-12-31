import { addDays, daysBetween } from "@/lib/ads/dates";

/** Parcerias: tipos, etapas e a validade das autorizações de uso. */

export const PARTNER_KINDS = ["ugc", "influencer", "press"] as const;
export type PartnerKind = (typeof PARTNER_KINDS)[number];
export const KIND_LABELS: Record<PartnerKind, string> = {
  ugc: "Criador UGC",
  influencer: "Influenciador",
  press: "Imprensa",
};

export const PARTNER_STAGES = ["contatar", "contatado", "negociando", "fechado", "entregue", "recusado"] as const;
export type PartnerStage = (typeof PARTNER_STAGES)[number];
export const PARTNER_STAGE_LABELS: Record<PartnerStage, string> = {
  contatar: "A contatar",
  contatado: "Contatado",
  negociando: "Negociando",
  fechado: "Fechado",
  entregue: "Entregue",
  recusado: "Recusado",
};
export const PARTNER_STAGE_TONES = {
  contatar: "neutral",
  contatado: "info",
  negociando: "warning",
  fechado: "accent",
  entregue: "success",
  recusado: "neutral",
} as const satisfies Record<PartnerStage, string>;

export const CHANNELS = ["organico", "anuncios", "site", "email", "impresso", "outros"] as const;
export type Channel = (typeof CHANNELS)[number];
export const CHANNEL_LABELS: Record<Channel, string> = {
  organico: "Posts do perfil",
  anuncios: "Anúncios",
  site: "Site e páginas",
  email: "E-mail e WhatsApp",
  impresso: "Impressos e loja",
  outros: "Outros",
};

/** A partir de quantos dias do fim a renovação entra na lista do que fazer. */
export const EXPIRING_DAYS = 30;

export type AuthorizationState = "vigente" | "futura" | "vencendo" | "vencida" | "retirado" | "revogada";

export function authorizationState(
  a: { startsOn: string; endsOn: string | null; closedReason: "retirado" | "revogada" | null },
  today: string,
): AuthorizationState {
  if (a.closedReason) return a.closedReason;
  if (a.endsOn && a.endsOn < today) return "vencida";
  if (a.startsOn > today) return "futura";
  return a.endsOn && a.endsOn <= addDays(today, EXPIRING_DAYS) ? "vencendo" : "vigente";
}

export const AUTHORIZATION_LABELS: Record<AuthorizationState, string> = {
  vigente: "Vigente",
  futura: "Ainda não começou",
  vencendo: "Vence em breve",
  vencida: "Vencida",
  retirado: "Encerrada, fora do ar",
  revogada: "Revogada pela pessoa",
};
export const AUTHORIZATION_TONES = {
  vigente: "success",
  futura: "neutral",
  vencendo: "warning",
  vencida: "danger",
  retirado: "neutral",
  revogada: "neutral",
} as const satisfies Record<AuthorizationState, string>;

/** "vence hoje", "vence em 12 dias", "venceu há 3 dias". */
export function expiryText(endsOn: string, today: string): string {
  const d = daysBetween(today, endsOn);
  if (d === 0) return "vence hoje";
  const n = Math.abs(d);
  const days = n === 1 ? "1 dia" : `${n} dias`;
  return d > 0 ? `vence em ${days}` : `venceu há ${days}`;
}

interface AuthorizationTerm {
  startsOn: string;
  endsOn: string | null;
  channels: readonly string[];
  closedReason: "retirado" | "revogada" | null;
}

/**
 * Por que a pessoa não pode aparecer neste canal nesta data; nulo quando uma
 * autorização em vigor cobre o uso. Com várias, diz o motivo da mais próxima de valer.
 */
export function usageProblem(list: readonly AuthorizationTerm[], channel: Channel, on: string): string | null {
  const br = (d: string) => d.split("-").reverse().join("/");
  const open = list.filter((a) => !a.closedReason);
  const here = open.filter((a) => a.channels.includes(channel));
  if (here.some((a) => a.startsOn <= on && (!a.endsOn || a.endsOn >= on))) return null;
  const next = here.filter((a) => a.startsOn > on).sort((a, b) => a.startsOn.localeCompare(b.startsOn))[0];
  if (next) return `a autorização só começa em ${br(next.startsOn)}`;
  const last = here.sort((a, b) => b.endsOn!.localeCompare(a.endsOn!))[0];
  if (last) return `a autorização vale até ${br(last.endsOn!)}`;
  if (open.length) return `a autorização não inclui ${CHANNEL_LABELS[channel].toLowerCase()}`;
  return list.some((a) => a.closedReason === "revogada")
    ? "a pessoa revogou a autorização"
    : "não há autorização registrada";
}
