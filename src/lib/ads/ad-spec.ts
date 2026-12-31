/**
 * Monta o conteúdo de um anúncio novo da Meta a partir de um anúncio que já
 * existe: Página, Instagram, botão e destino (site, formulário, WhatsApp) vêm
 * do modelo; mudam o texto e a imagem ou o vídeo.
 */
export type CallToAction = { type: string; value?: Record<string, unknown> };
type PostData = Record<string, unknown> & { call_to_action?: CallToAction };
export interface StorySpec {
  page_id?: string;
  instagram_user_id?: string;
  link_data?: PostData;
  video_data?: PostData;
  [other: string]: unknown;
}

export interface NewAd {
  headline: string;
  primaryText: string;
  description: string;
  /** Troca o endereço do modelo. Só vale em anúncio que leva a um site. */
  link: string | null;
  media: { kind: "image"; hash: string } | { kind: "video"; videoId: string; coverHash: string };
}

const str = (v: unknown) => (typeof v === "string" && v ? v : null);

/** Para onde o modelo leva quem clica. */
export function destinationOf(spec: StorySpec): "site" | "formulario" | "mensagem" | "outro" {
  const cta = (spec.link_data ?? spec.video_data)?.call_to_action;
  if (str(cta?.value?.lead_gen_form_id)) return "formulario";
  if (cta?.value?.app_destination || /WHATSAPP|MESSAGE|DIRECT/.test(cta?.type ?? "")) return "mensagem";
  return modelLink(spec) ? "site" : "outro";
}

const modelLink = (spec: StorySpec): string | null =>
  str(spec.link_data?.link) ?? str((spec.link_data ?? spec.video_data)?.call_to_action?.value?.link);

/** Por que este anúncio não serve de modelo; nulo quando serve. */
export function modelProblem(spec: StorySpec | null, changesLink: boolean): string | null {
  const data = spec?.link_data ?? spec?.video_data;
  if (!spec?.page_id || !data)
    return "Este anúncio usa uma publicação existente ou um formato automático da Meta e não serve de modelo. Escolha outro.";
  if (Array.isArray(data.child_attachments)) return "Este anúncio é um carrossel e não serve de modelo. Escolha outro.";
  const to = destinationOf(spec);
  if (to === "outro") return "Este anúncio não tem um destino que possa ser copiado. Escolha outro.";
  if (changesLink && to !== "site")
    return `Este modelo leva a ${to === "formulario" ? "um formulário" : "uma conversa"}, não a um site. Deixe o endereço em branco.`;
  return null;
}

export function buildStorySpec(model: StorySpec, ad: NewAd): StorySpec {
  const problem = modelProblem(model, Boolean(ad.link));
  if (problem) throw new Error(problem);
  const from = (model.link_data ?? model.video_data)!;
  const link = ad.link ?? modelLink(model);
  const cta = from.call_to_action;
  const value = { ...cta?.value };
  if (ad.link && value.link) value.link = ad.link;
  const shared = from.page_welcome_message ? { page_welcome_message: from.page_welcome_message } : {};
  const base: StorySpec = {
    page_id: model.page_id,
    ...(model.instagram_user_id ? { instagram_user_id: model.instagram_user_id } : {}),
  };
  if (ad.media.kind === "image")
    return {
      ...base,
      link_data: {
        ...shared,
        // Formulários e conversas também exigem um endereço; este é o que a própria Meta usa.
        link: link ?? "http://fb.me/",
        message: ad.primaryText,
        name: ad.headline,
        ...(ad.description ? { description: ad.description } : {}),
        image_hash: ad.media.hash,
        ...(cta ? { call_to_action: { type: cta.type, ...(cta.value ? { value } : {}) } } : {}),
      },
    };
  return {
    ...base,
    video_data: {
      ...shared,
      video_id: ad.media.videoId,
      image_hash: ad.media.coverHash,
      title: ad.headline,
      message: ad.primaryText,
      ...(ad.description ? { link_description: ad.description } : {}),
      // No vídeo, o endereço só existe dentro do botão.
      call_to_action: {
        type: cta?.type ?? "LEARN_MORE",
        value: { ...value, ...(value.link || !link ? {} : { link }) },
      },
    },
  };
}
