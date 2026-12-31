import { describe, expect, it } from "vitest";
import { generateImage, generateVideo } from "@/server/ai/media";
import { IntegrationError } from "@/server/errors";
import { bodyOf, fakeFetch, type FakeReply, type FakeRoute } from "../support/fake-fetch";
import { samplePng } from "../integration/helpers";

const PNG = samplePng(64, 64);
const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from("ftypisom"), Buffer.alloc(64)]);
const b64 = PNG.toString("base64");
const API = "https://generativelanguage.googleapis.com/v1beta";

const base = { apiKey: "AIza-teste", prompt: "Uma xícara na mesa", images: [], timeoutMs: 2_000, pollMs: 1 };
const interaction = (content: unknown[], extra: object = {}): FakeReply => ({
  json: {
    status: "completed",
    steps: [
      { type: "thought", content: [{ type: "thought", text: "pensando" }] },
      { type: "model_output", content },
    ],
    usage: { total_input_tokens: 40, total_output_tokens: 1700, total_thought_tokens: 100 },
    ...extra,
  },
});
const post = (reply: FakeReply): FakeRoute => ({ method: "POST", match: /./, reply: () => reply });
const caught = async (p: Promise<unknown>) => (await p.catch((e) => e)) as IntegrationError & { usage?: object };

describe("imagem por IA (rede simulada)", () => {
  it("Gemini: pede imagem 2K no formato, com as referências antes do texto, sem guardar o pedido", async () => {
    const net = fakeFetch([post(interaction([{ type: "image", mime_type: "image/png", data: b64 }]))]);
    const r = await generateImage(
      "gemini",
      { ...base, model: "gemini-nano-banana-3", images: [{ data: PNG, mimeType: "image/png" }], fetch: net.fn },
      "4:5",
    );
    expect(r.data.equals(PNG)).toBe(true);
    // Raciocínio custa um quarto da imagem: 1700 + 100 / 4.
    expect(r.usage).toMatchObject({ inputTokens: 40, outputTokens: 1725 });
    const { url, init } = net.calls[0]!;
    expect(url.href).toBe(`${API}/interactions`);
    expect(new Headers(init.headers).get("x-goog-api-key")).toBe("AIza-teste");
    expect(bodyOf(init)).toMatchObject({
      model: "gemini-nano-banana-3",
      store: false,
      input: [
        { type: "image", mime_type: "image/png", data: b64 },
        { type: "text", text: "Uma xícara na mesa" },
      ],
      response_format: { type: "image", aspect_ratio: "4:5", image_size: "2K" },
    });
  });

  it("Gemini: lê o erro que vem em lista, e a recusa leva o consumo cobrado", async () => {
    const error = [{ error: { message: "API key not valid", details: [{ reason: "API_KEY_INVALID" }] } }];
    const req = { ...base, model: "gemini-nano-banana-3" };
    const auth = await caught(
      generateImage("gemini", { ...req, fetch: fakeFetch([post({ status: 400, json: error })]).fn }, "1:1"),
    );
    expect(auth).toMatchObject({ code: "auth_failed", retryable: false });

    const refused = await caught(
      generateImage("gemini", { ...req, fetch: fakeFetch([post(interaction([{ type: "text" }]))]).fn }, "1:1"),
    );
    expect(refused).toMatchObject({ code: "refused", retryable: false, usage: { inputTokens: 40 } });

    const broken = interaction([{ type: "image", data: Buffer.from("<html>não é imagem</html>").toString("base64") }]);
    const invalid = await caught(generateImage("gemini", { ...req, fetch: fakeFetch([post(broken)]).fn }, "1:1"));
    expect(invalid.code).toBe("invalid_output");
  });

  it("OpenAI: cria do zero ou edita com referência, e separa o custo do texto", async () => {
    const reply = {
      json: {
        data: [{ b64_json: b64 }],
        usage: {
          input_tokens: 900,
          output_tokens: 1200,
          input_tokens_details: { text_tokens: 100, image_tokens: 800 },
        },
      },
    };
    const net = fakeFetch([post(reply)]);
    const req = { ...base, model: "gpt-image-2.6-flare", fetch: net.fn };
    const r = await generateImage("openai", { ...req, images: [{ data: PNG, mimeType: "image/png" }] }, "9:16");
    // 800 de imagem + 100 de texto a 5/8 do preço.
    expect(r.usage).toMatchObject({ inputTokens: 863, outputTokens: 1200 });
    await generateImage("openai", req, "4:5");
    expect(net.calls.map((c) => c.url.pathname)).toEqual(["/v1/images/edits", "/v1/images/generations"]);
    expect(bodyOf(net.calls[0]!.init)).toMatchObject({
      size: "1088x1936",
      images: [{ image_url: `data:image/png;base64,${b64}` }],
    });
    expect(bodyOf(net.calls[1]!.init)).not.toHaveProperty("images");
  });

  it("OpenAI: bloqueio, falta de crédito e limite têm causas próprias", async () => {
    const run = (status: number, code: string | null) =>
      caught(
        generateImage(
          "openai",
          {
            ...base,
            model: "gpt-image-2.6-flare",
            fetch: fakeFetch([post({ status, json: { error: { code, message: "x" } } })]).fn,
          },
          "1:1",
        ),
      );
    expect(await run(400, "moderation_blocked")).toMatchObject({ code: "refused", retryable: false });
    expect(await run(429, "insufficient_quota")).toMatchObject({ code: "insufficient_quota", retryable: false });
    expect(await run(429, null)).toMatchObject({ code: "rate_limited", retryable: true });
    expect(await run(403, null)).toMatchObject({ code: "permission_denied" });
  });
});

describe("vídeo por IA (rede simulada)", () => {
  const image = [{ data: PNG, mimeType: "image/png" }];
  const uri = `${API}/files/abc-123:download?alt=media`;
  const video = { ...base, model: "gemini-omni-1.2-flash", images: image };
  /** `fetch` simulado que também devolve bytes e redirecionamento. */
  function network(states: string[], location?: string) {
    const net = fakeFetch([
      post(interaction([{ type: "video", mime_type: "video/mp4", uri }], { usage: undefined })),
      { match: /files\/abc-123$/, reply: (_u, _i, n) => ({ json: { state: states[Math.min(n, states.length) - 1] } }) },
    ]);
    const seen: Array<{ url: string; key: string | null }> = [];
    const fn = (async (input: string, init: RequestInit = {}) => {
      seen.push({ url: input, key: new Headers(init.headers).get("x-goog-api-key") });
      if (input === uri && location) return new Response(null, { status: 302, headers: { location } });
      if (input === uri || input === location) return new Response(new Uint8Array(MP4));
      return net.fn(input, init);
    }) as unknown as typeof fetch;
    return { fn, seen, calls: net.calls };
  }

  it("anima a imagem, espera o arquivo e baixa; sem consumo na resposta, conta pelos segundos", async () => {
    const net = network(["PROCESSING", "ACTIVE"]);
    const r = await generateVideo({ ...video, fetch: net.fn }, 8);
    expect(r.data.equals(MP4)).toBe(true);
    expect(r.usage.outputTokens).toBe(8 * 5792);
    expect(bodyOf(net.calls[0]!.init)).toMatchObject({
      store: true,
      response_format: { type: "video", aspect_ratio: "9:16", duration: "8s", resolution: "720p", delivery: "uri" },
      generation_config: { video_config: { task: "image_to_video" } },
    });
  });

  it("segue o redirecionamento só dentro do Google e sem mandar a chave", async () => {
    const inside = network(["ACTIVE"], "https://storage.googleapis.com/video.mp4");
    await generateVideo({ ...video, fetch: inside.fn }, 5);
    expect(inside.seen.at(-1)).toEqual({ url: "https://storage.googleapis.com/video.mp4", key: null });

    const outside = network(["ACTIVE"], "https://exemplo.com/video.mp4");
    const err = await caught(generateVideo({ ...video, fetch: outside.fn }, 5));
    expect(err).toMatchObject({ code: "failed", retryable: false, usage: { outputTokens: 5 * 5792 } });
    expect(outside.seen.some((c) => c.url.includes("exemplo.com"))).toBe(false);
  });

  it("arquivo que falhou no Google é erro com o consumo, sem repetir", async () => {
    const err = await caught(generateVideo({ ...video, fetch: network(["FAILED"]).fn }, 5));
    expect(err).toMatchObject({ retryable: false, usage: { outputTokens: 5 * 5792 } });
  });
});
