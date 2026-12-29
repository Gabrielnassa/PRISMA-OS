import Anthropic from "@anthropic-ai/sdk";
import type { BetaUsage } from "@anthropic-ai/sdk/resources/beta/messages/messages";
import { IntegrationError } from "../../errors";
import { toOutputJsonSchema } from "../json-schema";
import { pingProvider } from "../ping";
import type { AiProvider, Effort, StructuredRequest, StructuredResult, TokenUsage, UsageByModel } from "../types";

export interface AnthropicProviderOptions {
  apiKey: string;
  model: string;
  /** Quando definido (ANTHROPIC_EFFORT), substitui o esforço de cada skill. */
  effort?: Effort;
  fallbacks: boolean;
  timeoutMs: number;
  /** Injetável nos testes para simular a API sem rede. */
  fetch?: typeof fetch;
}

const FALLBACK_BETA = "server-side-fallback-2026-07-01";

/**
 * Modelos com fallback do servidor em recusas por política. O Haiku não tem, e
 * mandar o parâmetro para um modelo que não o aceita derruba o pedido.
 */
export function supportsServerFallback(model: string): boolean {
  return /^claude-(?:fable-5|mythos-5|opus-5|sonnet-5-)/.test(model);
}

function usageFrom(u: {
  input_tokens: number;
  output_tokens: number;
  cache_read_input_tokens?: number | null;
  cache_creation_input_tokens?: number | null;
}): TokenUsage {
  return {
    inputTokens: u.input_tokens ?? 0,
    outputTokens: u.output_tokens ?? 0,
    cacheReadTokens: u.cache_read_input_tokens ?? 0,
    cacheWriteTokens: u.cache_creation_input_tokens ?? 0,
  };
}

function addUsage(a: TokenUsage, b: TokenUsage): TokenUsage {
  return {
    inputTokens: a.inputTokens + b.inputTokens,
    outputTokens: a.outputTokens + b.outputTokens,
    cacheReadTokens: a.cacheReadTokens + b.cacheReadTokens,
    cacheWriteTokens: a.cacheWriteTokens + b.cacheWriteTokens,
  };
}

/**
 * Consumo cobrado por modelo. Com o fallback do servidor, `usage` cobre só a
 * tentativa que produziu a resposta; `usage.iterations` traz cada tentativa
 * (inclusive a recusada no meio da resposta, que também é cobrada).
 */
export function billedUsage(
  usage: BetaUsage,
  requestModel: string,
  responseModel: string,
): { total: TokenUsage; byModel: UsageByModel } {
  const iterations = usage.iterations ?? [];
  if (iterations.length === 0) {
    const total = usageFrom(usage);
    return { total, byModel: [{ model: responseModel, usage: total }] };
  }
  const byModel = new Map<string, TokenUsage>();
  for (const it of iterations) {
    const model = ("model" in it && it.model ? String(it.model) : null) ?? requestModel;
    const u = usageFrom(it);
    byModel.set(
      model,
      addUsage(byModel.get(model) ?? { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }, u),
    );
  }
  const list = [...byModel.entries()].map(([model, u]) => ({ model, usage: u }));
  return {
    total: list.reduce((acc, x) => addUsage(acc, x.usage), {
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
    }),
    byModel: list,
  };
}

/** Converte erros do SDK em erros de integração com indicação de nova tentativa. */
export function mapAnthropicError(err: unknown): IntegrationError {
  if (err instanceof IntegrationError) return err;
  if (err instanceof Anthropic.AuthenticationError) {
    return new IntegrationError(
      "A chave da API Anthropic foi recusada. Confira a chave do Claude em Integrações (ou ANTHROPIC_API_KEY no servidor).",
      false,
      {
        cause: err,
        providerCode: "auth_failed",
      },
    );
  }
  if (err instanceof Anthropic.PermissionDeniedError) {
    return new IntegrationError("A conta Anthropic não tem permissão para este modelo ou recurso.", false, {
      cause: err,
      providerCode: "permission_denied",
    });
  }
  if (err instanceof Anthropic.NotFoundError) {
    return new IntegrationError(
      "Modelo ou recurso não encontrado na API Anthropic. Confira o modelo do Claude em Integrações (ou ANTHROPIC_MODEL no servidor).",
      false,
      { cause: err, providerCode: "not_found" },
    );
  }
  if (err instanceof Anthropic.RateLimitError) {
    return new IntegrationError("Limite de requisições da API Anthropic atingido. Nova tentativa automática.", true, {
      cause: err,
      providerCode: "rate_limited",
    });
  }
  // Crédito esgotado chega como 402 (billing_error) ou, na forma antiga, como 400 com esta mensagem.
  if (err instanceof Anthropic.APIError && (err.status === 402 || /credit balance is too low/i.test(err.message))) {
    return new IntegrationError(
      "A conta Anthropic está sem crédito. Adicione saldo em platform.claude.com (Billing).",
      false,
      { cause: err, providerCode: "insufficient_quota" },
    );
  }
  if (err instanceof Anthropic.BadRequestError) {
    return new IntegrationError(`Requisição recusada pela API Anthropic: ${err.message}`, false, {
      cause: err,
      providerCode: "bad_request",
    });
  }
  if (err instanceof Anthropic.InternalServerError) {
    return new IntegrationError("A API Anthropic está temporariamente indisponível ou sobrecarregada.", true, {
      cause: err,
      providerCode: "provider_unavailable",
    });
  }
  if (err instanceof Anthropic.APIConnectionTimeoutError) {
    return new IntegrationError("Tempo limite excedido na chamada à API Anthropic.", true, {
      cause: err,
      providerCode: "timeout",
    });
  }
  if (err instanceof Anthropic.APIConnectionError) {
    return new IntegrationError("Falha de conexão com a API Anthropic.", true, {
      cause: err,
      providerCode: "connection_error",
    });
  }
  if (err instanceof Anthropic.APIError) {
    return new IntegrationError(`Erro da API Anthropic (${err.status ?? "?"}).`, (err.status ?? 0) >= 500, {
      cause: err,
      providerCode: "api_error",
    });
  }
  return new IntegrationError(`Falha inesperada ao chamar a IA: ${(err as Error)?.message ?? String(err)}`, false, {
    cause: err,
    providerCode: "unexpected",
  });
}

export class AnthropicProvider implements AiProvider {
  readonly id = "anthropic" as const;
  readonly label = "Anthropic (Claude)";
  readonly isDemo = false;
  readonly model: string;
  private readonly client: Anthropic;

  constructor(private readonly opts: AnthropicProviderOptions) {
    this.model = opts.model;
    this.client = new Anthropic({
      apiKey: opts.apiKey,
      timeout: opts.timeoutMs,
      // Uma nova tentativa no SDK; as demais ficam a cargo da fila (com backoff e registro).
      maxRetries: 1,
      ...(opts.fetch ? { fetch: opts.fetch } : {}),
    });
  }

  async generateStructured<T>(
    req: StructuredRequest<T>,
    opts?: { signal?: AbortSignal },
  ): Promise<StructuredResult<T>> {
    const started = Date.now();
    try {
      // `create` (e não `parse`): a recusa ou o corte por limite precisam ser
      // tratados antes de qualquer tentativa de interpretar o JSON.
      const response = await this.client.beta.messages.create(
        {
          model: this.model,
          max_tokens: req.maxTokens ?? 16000,
          ...(this.opts.fallbacks && supportsServerFallback(this.model)
            ? { betas: [FALLBACK_BETA], fallbacks: "default" as const }
            : {}),
          system: [{ type: "text", text: req.system, cache_control: { type: "ephemeral" } }],
          messages: [
            {
              role: "user",
              content: [
                { type: "text", text: req.context, cache_control: { type: "ephemeral" } },
                { type: "text", text: req.task },
              ],
            },
          ],
          output_config: {
            format: { type: "json_schema", schema: toOutputJsonSchema(req.schema) },
            effort: this.opts.effort ?? req.effort ?? "medium",
          },
        },
        { signal: opts?.signal },
      );
      const { total: usage, byModel: usageByModel } = billedUsage(response.usage, this.model, response.model);
      const billing = { usage, usageByModel, model: response.model };
      if (response.stop_reason === "refusal") {
        throw Object.assign(
          new IntegrationError("O modelo recusou a solicitação por política de uso. Revise o briefing.", false, {
            providerCode: "refused",
          }),
          billing,
        );
      }
      if (response.stop_reason === "max_tokens") {
        throw Object.assign(
          new IntegrationError("A resposta da IA foi interrompida pelo limite de tokens.", false, {
            providerCode: "max_tokens",
          }),
          billing,
        );
      }
      // Opus 5.6 e Sonnet 5.6: o modelo não conseguiu seguir o esquema (resposta cobrada e descartada).
      if ((response.stop_reason as string) === "schema_enforcement_failed") {
        throw Object.assign(
          new IntegrationError("A IA retornou um formato inválido para esta tarefa.", true, {
            providerCode: "invalid_output",
          }),
          billing,
        );
      }
      const text = response.content.find((b) => b.type === "text");
      let parsed: unknown = null;
      try {
        parsed = text && text.type === "text" ? JSON.parse(text.text) : null;
      } catch {
        parsed = null;
      }
      const validated = parsed === null ? null : req.schema.safeParse(parsed);
      if (!validated || !validated.success) {
        throw Object.assign(
          new IntegrationError("A IA retornou um formato inválido para esta tarefa.", true, {
            providerCode: "invalid_output",
          }),
          billing,
        );
      }
      return {
        data: validated.data,
        usage,
        usageByModel,
        model: response.model,
        provider: this.id,
        isDemo: false,
        stopReason: response.stop_reason ?? "end_turn",
        durationMs: Date.now() - started,
      };
    } catch (err) {
      if (err instanceof IntegrationError) throw err;
      throw mapAnthropicError(err);
    }
  }

  ping() {
    return pingProvider(this);
  }
}
