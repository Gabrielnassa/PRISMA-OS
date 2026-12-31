import { IntegrationError } from "../errors";
import type { Ratio } from "@/lib/creatives";
import { VIDEO_MODEL } from "@/lib/creatives";
import { sniffType } from "../media/sniff";
import { mapGeminiError } from "./providers/gemini";
import type { TokenUsage } from "./types";

/**
 * Imagem e vídeo por IA. Gemini pela Interactions API (imagem e vídeo) e OpenAI
 * pela Image API. Formatos conferidos na documentação oficial em 31/12/2026;
 * sem chaves neste ambiente, foram testados contra respostas simuladas.
 */

export interface MediaImage {
  data: Buffer;
  mimeType: string;
}

interface MediaRequest {
  apiKey: string;
  model: string;
  prompt: string;
  /** Fotos do cliente, na ordem. No vídeo, a primeira é o quadro inicial. */
  images: MediaImage[];
  timeoutMs: number;
  fetch?: typeof fetch;
  /** Intervalo entre consultas ao vídeo (testes usam um valor curto). */
  pollMs?: number;
}

export interface MediaResult {
  data: Buffer;
  /**
   * Consumo na tarifa do modelo. Texto e raciocínio custam menos que a imagem
   * ou o vídeo na saída, e entram aqui convertidos para a tarifa cadastrada.
   */
  usage: TokenUsage;
}

/** Tamanho em pixels na OpenAI (múltiplos de 16, a partir de 1088 de largura). */
const OPENAI_SIZE: Record<Ratio, string> = { "1:1": "1088x1088", "4:5": "1088x1360", "9:16": "1088x1936" };
/** Tokens de saída de uma imagem 2K no Gemini, quando a resposta não informa o consumo. */
const GEMINI_IMAGE_TOKENS = 1680;
/** Vídeo em 720p de até 15 segundos fica bem abaixo disto. */
const MAX_BYTES = 200 * 1024 * 1024;
const GEMINI = "https://generativelanguage.googleapis.com/v1beta";

const usage = (inputTokens: number, outputTokens: number): TokenUsage => ({
  inputTokens: Math.ceil(inputTokens),
  outputTokens: Math.ceil(outputTokens),
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
});

/** Falha depois da resposta: a IA pode ter cobrado, então o consumo acompanha o erro. */
const billedError = (message: string, code: string, used: TokenUsage) =>
  Object.assign(new IntegrationError(message, false, { providerCode: code }), { usage: used });

const REFUSED = "A IA recusou o pedido por política de uso. Mude a descrição da imagem e tente de novo.";

async function send(req: MediaRequest, name: string, url: string, init: RequestInit): Promise<Response> {
  try {
    return await (req.fetch ?? fetch)(url, {
      redirect: "error",
      ...init,
      signal: AbortSignal.timeout(req.timeoutMs),
    });
  } catch (err) {
    const timeout = (err as Error)?.name === "TimeoutError";
    // Não repete sozinho: a IA pode ter gerado (e cobrado) antes da queda.
    throw new IntegrationError(
      timeout ? `O ${name} demorou demais para responder. Tente de novo.` : `Falha de conexão com o ${name}.`,
      false,
      { cause: err, providerCode: timeout ? "timeout" : "connection_error" },
    );
  }
}

async function readJson(res: Response): Promise<unknown> {
  try {
    return JSON.parse(await res.text());
  } catch {
    return null;
  }
}

function check(data: Buffer, category: "image" | "video", used: TokenUsage): Buffer {
  if (data.length === 0 || data.length > MAX_BYTES || sniffType(data)?.category !== category)
    throw billedError("A IA devolveu um arquivo que não abre. Tente de novo.", "invalid_output", used);
  return data;
}

// ---------------------------------------------------------------------------
// Gemini
// ---------------------------------------------------------------------------

interface Interaction {
  status?: string;
  steps?: Array<{ type?: string; content?: Array<{ type?: string; data?: string; uri?: string }> }>;
  usage?: { total_input_tokens?: number; total_output_tokens?: number; total_thought_tokens?: number };
}

async function interact(
  req: MediaRequest,
  body: Record<string, unknown>,
  kind: "image" | "video",
  opts: { minOutput: number; thoughtWeight: number },
): Promise<MediaResult> {
  const res = await send(req, "Gemini", `${GEMINI}/interactions`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-goog-api-key": req.apiKey,
      "api-revision": "2026-05-20",
    },
    body: JSON.stringify({
      model: req.model,
      input: [
        ...req.images.map((i) => ({ type: "image", mime_type: i.mimeType, data: i.data.toString("base64") })),
        { type: "text", text: req.prompt },
      ],
      store: false,
      ...body,
    }),
  });
  const json = await readJson(res);
  // Nesta API, o erro vem dentro de uma lista.
  if (!res.ok) throw mapGeminiError(res.status, Array.isArray(json) ? json[0] : json);
  const r = (json ?? {}) as Interaction;
  const out = (r.steps ?? [])
    .filter((s) => s.type === "model_output")
    .flatMap((s) => s.content ?? [])
    .find((c) => c.type === kind && (c.data || c.uri));
  const u = r.usage;
  const used = usage(
    u?.total_input_tokens ?? 0,
    Math.max(u?.total_output_tokens ?? 0, out ? opts.minOutput : 0) +
      (u?.total_thought_tokens ?? 0) * opts.thoughtWeight,
  );
  if (!out) {
    // Sem arquivo na saída: o filtro de conteúdo barrou, ou a geração falhou.
    if (r.status === "completed" || r.status === "incomplete") throw billedError(REFUSED, "refused", used);
    throw billedError("O Gemini não conseguiu concluir a geração. Tente de novo.", "failed", used);
  }
  const data = out.data ? Buffer.from(out.data, "base64") : await download(req, out.uri!, used);
  return { data: check(data, kind, used), usage: used };
}

/**
 * Vídeo entregue por endereço: espera o Google terminar o arquivo e baixa. A
 * chave só vai para a API; se o download redirecionar, segue sem ela e só
 * dentro do Google.
 */
async function download(req: MediaRequest, uri: string, used: TokenUsage): Promise<Buffer> {
  const failed = () =>
    billedError(
      "Não foi possível baixar o vídeo do Gemini. Peça um novo ou veja em aistudio.google.com.",
      "failed",
      used,
    );
  const id = /(?:^|\/)files\/([\w-]+)/.exec(uri)?.[1];
  if (!id) throw failed();
  const headers = { "x-goog-api-key": req.apiKey };
  const limit = Date.now() + req.timeoutMs;
  try {
    for (;;) {
      const res = await send(req, "Gemini", `${GEMINI}/files/${id}`, { headers });
      const state = ((await readJson(res)) as { state?: string } | null)?.state;
      if (res.ok && state === "ACTIVE") break;
      if (state === "FAILED" || (!res.ok && res.status < 500 && res.status !== 429) || Date.now() > limit)
        throw failed();
      await new Promise((r) => setTimeout(r, req.pollMs ?? 5_000));
    }
    let res = await send(req, "Gemini", `${GEMINI}/files/${id}:download?alt=media`, { headers, redirect: "manual" });
    if (res.status >= 300 && res.status < 400) {
      const next = new URL(res.headers.get("location") ?? "", GEMINI);
      if (next.protocol !== "https:" || !/\.(googleapis|googleusercontent)\.com$/.test(next.hostname)) throw failed();
      res = await send(req, "Gemini", next.href, {});
    }
    if (!res.ok || Number(res.headers.get("content-length") ?? 0) > MAX_BYTES) throw failed();
    return Buffer.from(await res.arrayBuffer());
  } catch (err) {
    // A geração já foi cobrada: qualquer falha aqui precisa levar o consumo.
    throw (err as { usage?: unknown }).usage ? err : failed();
  }
}

function geminiImage(req: MediaRequest, ratio: Ratio): Promise<MediaResult> {
  return interact(
    req,
    { response_format: { type: "image", mime_type: "image/jpeg", aspect_ratio: ratio, image_size: "2K" } },
    "image",
    // Raciocínio: US$ 7,50 por milhão, contra US$ 30 da imagem.
    { minOutput: GEMINI_IMAGE_TOKENS, thoughtWeight: 0.25 },
  );
}

/** Anima a primeira imagem, na vertical. */
export function generateVideo(req: MediaRequest, seconds: number): Promise<MediaResult> {
  return interact(
    req,
    {
      // Por endereço: a resposta direta só comporta vídeos de até 4 MB. Exige guardar o pedido no Google.
      store: true,
      response_format: {
        type: "video",
        aspect_ratio: "9:16",
        duration: `${seconds}s`,
        resolution: "720p",
        delivery: "uri",
      },
      generation_config: { video_config: { task: "image_to_video" } },
    },
    "video",
    // Raciocínio: US$ 9 por milhão, contra US$ 12 do vídeo.
    { minOutput: seconds * VIDEO_MODEL.tokensPerSecond, thoughtWeight: 0.75 },
  );
}

// ---------------------------------------------------------------------------
// OpenAI
// ---------------------------------------------------------------------------

interface OpenAiImages {
  data?: Array<{ b64_json?: string }>;
  usage?: {
    input_tokens?: number;
    output_tokens?: number;
    input_tokens_details?: { text_tokens?: number; image_tokens?: number };
  };
  error?: { code?: string | null; message?: string };
}

function openAiError(status: number, e: OpenAiImages["error"]): IntegrationError {
  const fail = (message: string, retryable: boolean, code: string) =>
    new IntegrationError(message, retryable, {
      providerCode: code,
      cause: new Error(`HTTP ${status}: ${String(e?.message ?? "").slice(0, 500)}`),
    });
  if (e?.code === "moderation_blocked") return fail(REFUSED, false, "refused");
  if (status === 401)
    return fail("A chave da OpenAI foi recusada. Confira a chave do ChatGPT em Integrações.", false, "auth_failed");
  if (e?.code === "insufficient_quota" || status === 402)
    return fail(
      "A conta da OpenAI está sem crédito. Adicione saldo em platform.openai.com.",
      false,
      "insufficient_quota",
    );
  if (status === 403)
    return fail(
      "A OpenAI recusou o acesso ao modelo de imagem. Talvez falte verificar a organização em platform.openai.com > Settings.",
      false,
      "permission_denied",
    );
  if (status === 429)
    return fail("Limite de uso da OpenAI atingido. Tente de novo em um minuto.", true, "rate_limited");
  if (status >= 500) return fail("A OpenAI está fora do ar no momento. Tente de novo.", true, "provider_unavailable");
  return fail(`A OpenAI recusou o pedido: ${String(e?.message ?? "").slice(0, 300)}`, false, "bad_request");
}

async function openAiImage(req: MediaRequest, ratio: Ratio): Promise<MediaResult> {
  const fields = {
    model: req.model,
    prompt: req.prompt,
    size: OPENAI_SIZE[ratio],
    quality: "medium",
    output_format: "jpeg",
  };
  const headers = { authorization: `Bearer ${req.apiKey}`, "content-type": "application/json" };
  const res = await send(
    req,
    "ChatGPT",
    `https://api.openai.com/v1/images/${req.images.length ? "edits" : "generations"}`,
    {
      method: "POST",
      headers,
      body: JSON.stringify(
        req.images.length
          ? {
              ...fields,
              images: req.images.map((i) => ({
                image_url: `data:${i.mimeType};base64,${i.data.toString("base64")}`,
              })),
            }
          : fields,
      ),
    },
  );
  const json = (await readJson(res)) as OpenAiImages | null;
  if (!res.ok) throw openAiError(res.status, json?.error);
  const u = json?.usage;
  const text = u?.input_tokens_details?.text_tokens ?? 0;
  // Texto na entrada custa US$ 5 por milhão, contra US$ 8 da imagem (a tarifa cadastrada).
  const used = usage((u?.input_tokens ?? 0) - text + (text * 5) / 8, u?.output_tokens ?? 0);
  const b64 = json?.data?.[0]?.b64_json;
  if (!b64) throw billedError("A OpenAI não devolveu a imagem. Tente de novo.", "failed", used);
  return { data: check(Buffer.from(b64, "base64"), "image", used), usage: used };
}

export function generateImage(provider: "gemini" | "openai", req: MediaRequest, ratio: Ratio): Promise<MediaResult> {
  return provider === "gemini" ? geminiImage(req, ratio) : openAiImage(req, ratio);
}
