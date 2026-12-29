import { IntegrationError } from "../../errors";
import { nullsToUndefined, toGeminiJsonSchema } from "../json-schema";
import { pingProvider } from "../ping";
import type { AiProvider, Effort, StructuredRequest, StructuredResult, TokenUsage } from "../types";

export interface GeminiProviderOptions {
  apiKey: string;
  model: string;
  timeoutMs: number;
  /** Injetável nos testes para simular a API sem rede. */
  fetch?: typeof fetch;
  /** Espera antes da nova tentativa (menor nos testes). */
  retryDelayMs?: number;
}

/** Endereço fixo: a chave nunca vai para outro servidor. */
const BASE = "https://generativelanguage.googleapis.com/v1beta/models";

/** O Gemini 3.8 Flash aceita low, medium e high. */
const THINKING: Record<Effort, "LOW" | "MEDIUM" | "HIGH"> = {
  low: "LOW",
  medium: "MEDIUM",
  high: "HIGH",
  xhigh: "HIGH",
  max: "HIGH",
};

/** Motivos de parada em que o conteúdo foi barrado por política. */
const BLOCKED = new Set(["SAFETY", "RECITATION", "BLOCKLIST", "PROHIBITED_CONTENT", "SPII", "ESCALATION"]);

interface GeminiUsage {
  promptTokenCount?: number;
  candidatesTokenCount?: number;
  thoughtsTokenCount?: number;
  cachedContentTokenCount?: number;
}

interface GeminiResponse {
  candidates?: Array<{
    content?: { parts?: Array<{ text?: string; thought?: boolean }> };
    finishReason?: string;
  }>;
  promptFeedback?: { blockReason?: string };
  usageMetadata?: GeminiUsage;
  modelVersion?: string;
}

/**
 * Consumo no formato do sistema: `promptTokenCount` inclui o que veio do cache,
 * e o raciocínio (thoughts) vem separado, mas é cobrado como saída.
 */
export function geminiUsage(u: GeminiUsage | undefined): TokenUsage {
  const cached = u?.cachedContentTokenCount ?? 0;
  return {
    inputTokens: Math.max(0, (u?.promptTokenCount ?? 0) - cached),
    outputTokens: (u?.candidatesTokenCount ?? 0) + (u?.thoughtsTokenCount ?? 0),
    cacheReadTokens: cached,
    cacheWriteTokens: 0,
  };
}

/** Converte uma resposta de erro HTTP da API em erro de integração. */
export function mapGeminiError(status: number, body: unknown): IntegrationError {
  const e = (body as { error?: { message?: unknown; details?: unknown } } | null)?.error;
  const message = typeof e?.message === "string" ? e.message.slice(0, 500) : "";
  const reasons = Array.isArray(e?.details)
    ? e.details.map((d: unknown) => String((d as { reason?: unknown } | null)?.reason ?? ""))
    : [];
  const fail = (text: string, retryable: boolean, providerCode: string) =>
    new IntegrationError(text, retryable, { providerCode, cause: new Error(`HTTP ${status}: ${message}`) });

  // Chave inválida chega como 400 com o motivo API_KEY_INVALID (não como 401).
  if (status === 401 || reasons.includes("API_KEY_INVALID") || reasons.includes("API_KEY_EXPIRED")) {
    return fail(
      "A chave da API do Gemini foi recusada. Confira a chave do Gemini em Integrações (ou GEMINI_API_KEY no servidor).",
      false,
      "auth_failed",
    );
  }
  if (status === 402 || (status === 429 && /prepa(?:y|id)|credit/i.test(message))) {
    return fail(
      "A conta do Gemini está sem crédito. Adicione saldo em aistudio.google.com (Billing).",
      false,
      "insufficient_quota",
    );
  }
  if (status === 403) {
    return fail(
      "O Google recusou o acesso: confira em aistudio.google.com se a chave está ativa e se a cobrança do projeto está em dia.",
      false,
      "permission_denied",
    );
  }
  if (status === 404) {
    return fail(
      "Modelo não encontrado na API do Gemini. Confira o modelo do Gemini em Integrações (ou GEMINI_MODEL no servidor).",
      false,
      "not_found",
    );
  }
  if (status === 429) {
    return fail("Limite de requisições da API do Gemini atingido. Nova tentativa automática.", true, "rate_limited");
  }
  if (status === 408 || status >= 500) {
    return fail("A API do Gemini está temporariamente indisponível ou sobrecarregada.", true, "provider_unavailable");
  }
  if (status === 400) return fail(`Requisição recusada pela API do Gemini: ${message}`, false, "bad_request");
  return fail(`Erro da API do Gemini (${status}).`, false, "api_error");
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Gemini pela API oficial `generateContent`, com saída estruturada
 * (`responseFormat.text.schema`) e nível de raciocínio. `store: false`: o pedido
 * não fica nos registros do projeto (em projetos pagos novos, o padrão é guardar).
 */
export class GeminiProvider implements AiProvider {
  readonly id = "gemini" as const;
  readonly label = "Google (Gemini)";
  readonly isDemo = false;
  readonly model: string;

  constructor(private readonly opts: GeminiProviderOptions) {
    this.model = opts.model;
  }

  async generateStructured<T>(
    req: StructuredRequest<T>,
    opts?: { signal?: AbortSignal },
  ): Promise<StructuredResult<T>> {
    const started = Date.now();
    const response = await this.call(
      {
        systemInstruction: { parts: [{ text: req.system }] },
        contents: [{ role: "user", parts: [{ text: req.context }, { text: req.task }] }],
        store: false,
        generationConfig: {
          maxOutputTokens: req.maxTokens ?? 16000,
          thinkingConfig: { thinkingLevel: THINKING[req.effort ?? "medium"] },
          responseFormat: { text: { mimeType: "APPLICATION_JSON", schema: toGeminiJsonSchema(req.schema) } },
        },
      },
      opts?.signal,
    );

    const usage = geminiUsage(response.usageMetadata);
    const model = response.modelVersion || this.model;
    // A resposta pode trazer a versão do modelo (ex.: gemini-3.8-flash-001); a tarifa é a do nome pedido.
    const billedModel = model.startsWith(`${this.model}-`) ? this.model : model;
    const billing = { usage, usageByModel: [{ model: billedModel, usage }], model };
    const fail = (text: string, retryable: boolean, providerCode: string) =>
      Object.assign(new IntegrationError(text, retryable, { providerCode }), billing);

    const candidate = response.candidates?.[0];
    const finish = candidate?.finishReason ?? "";
    if (response.promptFeedback?.blockReason || BLOCKED.has(finish)) {
      throw fail("O modelo recusou a solicitação por política de uso. Revise o briefing.", false, "refused");
    }
    if (finish === "MAX_TOKENS") {
      throw fail("A resposta da IA foi interrompida pelo limite de tokens.", false, "max_tokens");
    }
    if (!candidate || finish !== "STOP") {
      throw fail("A API do Gemini não conseguiu concluir a resposta.", true, "failed");
    }
    const text = (candidate.content?.parts ?? [])
      .filter((p) => !p.thought)
      .map((p) => p.text ?? "")
      .join("");
    let parsed: unknown = null;
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = null;
    }
    let validated = parsed === null ? null : req.schema.safeParse(parsed);
    if (validated && !validated.success) validated = req.schema.safeParse(nullsToUndefined(parsed));
    if (!validated?.success) throw fail("A IA retornou um formato inválido para esta tarefa.", true, "invalid_output");
    return {
      data: validated.data,
      usage,
      usageByModel: billing.usageByModel,
      model,
      provider: this.id,
      isDemo: false,
      stopReason: finish,
      durationMs: Date.now() - started,
    };
  }

  ping() {
    return pingProvider(this);
  }

  /** Uma nova tentativa em falha passageira, como os SDKs das outras IAs; as demais ficam a cargo da fila. */
  private async call(body: unknown, signal?: AbortSignal): Promise<GeminiResponse> {
    for (let attempt = 0; ; attempt++) {
      let error: IntegrationError;
      let retryAfterMs = 0;
      try {
        const timeout = AbortSignal.timeout(this.opts.timeoutMs);
        const res = await (this.opts.fetch ?? fetch)(`${BASE}/${encodeURIComponent(this.model)}:generateContent`, {
          method: "POST",
          headers: { "content-type": "application/json", "x-goog-api-key": this.opts.apiKey },
          body: JSON.stringify(body),
          // A chave vai num cabeçalho próprio, que o fetch repassaria num redirecionamento.
          redirect: "error",
          signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        });
        const raw = await res.text();
        let json: unknown = null;
        try {
          json = JSON.parse(raw);
        } catch {
          json = null;
        }
        if (res.ok) {
          if (json && typeof json === "object") return json as GeminiResponse;
          error = new IntegrationError("A API do Gemini devolveu uma resposta ilegível.", true, {
            providerCode: "failed",
          });
        } else {
          error = mapGeminiError(res.status, json);
        }
        retryAfterMs = Number(res.headers.get("retry-after")) * 1000 || 0;
      } catch (err) {
        if ((err as Error)?.name === "TimeoutError") {
          throw new IntegrationError("Tempo limite excedido na chamada à API do Gemini.", true, {
            cause: err,
            providerCode: "timeout",
          });
        }
        if (signal?.aborted) {
          throw new IntegrationError("Chamada à API do Gemini cancelada.", false, {
            cause: err,
            providerCode: "cancelled",
          });
        }
        error = new IntegrationError("Falha de conexão com a API do Gemini.", true, {
          cause: err,
          providerCode: "connection_error",
        });
      }
      // Espera longa pedida pela API: melhor a reserva ou a fila do que segurar a chamada.
      if (!error.retryable || attempt >= 1 || retryAfterMs > 10_000) throw error;
      await wait(retryAfterMs || (this.opts.retryDelayMs ?? 1000));
    }
  }
}
