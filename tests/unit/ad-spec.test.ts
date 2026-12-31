import { describe, expect, it } from "vitest";
import { buildStorySpec, destinationOf, modelProblem, type StorySpec } from "../../src/lib/ads/ad-spec";

const text = { headline: "Título novo", primaryText: "Texto novo", description: "", link: null };
const image = { kind: "image" as const, hash: "h1" };
const video = { kind: "video" as const, videoId: "v1", coverHash: "h2" };
const site: StorySpec = {
  page_id: "10",
  instagram_user_id: "20",
  link_data: {
    link: "https://clinica.example/agendar",
    message: "Antigo",
    name: "Antigo",
    image_hash: "velho",
    picture: "https://fbcdn.example/velha.jpg",
    call_to_action: { type: "BOOK_TRAVEL", value: { link: "https://clinica.example/agendar" } },
  },
};
const formAd: StorySpec = {
  page_id: "10",
  video_data: {
    video_id: "velho",
    image_url: "https://fbcdn.example/velha.jpg",
    call_to_action: { type: "SIGN_UP", value: { lead_gen_form_id: "77" } },
  },
};
const whats: StorySpec = {
  page_id: "10",
  link_data: {
    link: "https://api.whatsapp.com/send",
    page_welcome_message: '{"text":"Oi"}',
    call_to_action: { type: "WHATSAPP_MESSAGE", value: { app_destination: "WHATSAPP" } },
  },
};

describe("anúncio novo a partir de um modelo", () => {
  it("troca texto e imagem e mantém Página, Instagram, botão e destino", () => {
    expect(buildStorySpec(site, { ...text, description: "Desc", media: image })).toEqual({
      page_id: "10",
      instagram_user_id: "20",
      link_data: {
        link: "https://clinica.example/agendar",
        message: "Texto novo",
        name: "Título novo",
        description: "Desc",
        image_hash: "h1",
        call_to_action: { type: "BOOK_TRAVEL", value: { link: "https://clinica.example/agendar" } },
      },
    });
  });

  it("o endereço novo troca nos dois lugares, sem mexer no modelo", () => {
    const out = buildStorySpec(site, { ...text, link: "https://clinica.example/novo", media: image });
    expect(JSON.stringify(out)).not.toContain("agendar");
    expect(site.link_data!.link).toBe("https://clinica.example/agendar");
  });

  it("de imagem para vídeo, o endereço vai no botão", () => {
    expect(buildStorySpec({ ...site, link_data: { link: "https://a.example/" } }, { ...text, media: video })).toEqual({
      page_id: "10",
      instagram_user_id: "20",
      video_data: {
        video_id: "v1",
        image_hash: "h2",
        title: "Título novo",
        message: "Texto novo",
        call_to_action: { type: "LEARN_MORE", value: { link: "https://a.example/" } },
      },
    });
  });

  it("formulário e WhatsApp continuam indo para o mesmo lugar", () => {
    expect(destinationOf(formAd)).toBe("formulario");
    expect(buildStorySpec(formAd, { ...text, media: image }).link_data!.call_to_action).toEqual({
      type: "SIGN_UP",
      value: { lead_gen_form_id: "77" },
    });
    expect(destinationOf(whats)).toBe("mensagem");
    expect(buildStorySpec(whats, { ...text, media: video }).video_data!.page_welcome_message).toBe('{"text":"Oi"}');
    expect(modelProblem(whats, true)).toContain("conversa");
    expect(modelProblem(formAd, true)).toContain("formulário");
  });

  it("recusa carrossel, publicação existente e modelo sem destino", () => {
    expect(modelProblem({ page_id: "10", link_data: { link: "x", child_attachments: [{}] } }, false)).toContain(
      "carrossel",
    );
    expect(modelProblem(null, false)).toContain("não serve de modelo");
    expect(modelProblem({ page_id: "10", video_data: { video_id: "1" } }, false)).toContain("destino");
    expect(modelProblem(site, true)).toBeNull();
  });
});
