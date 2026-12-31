import OpenAI from "openai";
import type { Response as OpenAiResponse, ResponseUsage } from "openai/resources/responses/responses";
import { IntegrationError } from "../../errors";
import { nullsToUndefined, toOpenAiJsonSchema } from "../json-schema";
import { pingProvider } from "../ping";
import type { AiProvider, Effort, StructuredRequest, StructuredResult, TokenUsage } from "../types";

/**
 * API que fala o protocolo da OpenAI. Os endereços são fixos no código: nenhum
 * vem de configuração ou da tela, para a chave nunca ir para outro lugar.
 */
interface CompatibleApi {
  id: "openai" | "muse";
  label: string;
  /** Nome da API nas mensagens de erro. */
  api: string;
  /** Nome da IA em Integrações. */
  name: string;
  keyEnv: string;
  modelEnv: string;
  billing: string;
  /** Vazio: o endereço padrão do SDK da OpenAI. */
  baseURL?: string;
}

export const OPENAI_API: CompatibleApi = {
  id: "openai",
  label: "OpenAI (ChatGPT)",
  api: "OpenAI",
  name: "ChatGPT",
  keyEnv: "OPENAI_API_KEY",
  modelEnv: "OPENAI_MODEL",
  billing: "platform.openai.com (Billing)",
};

/** Meta Model API: mesma Responses API, com esquema de no máximo 10 níveis e sem recursão. */
export const MUSE_API: CompatibleApi = {
  id: "muse",
  label: "Meta (Muse)",
  api: "da Meta",
  name: "Muse",
  keyEnv: "MUSE_API_KEY",
  modelEnv: "MUSE_MODEL",
  billing: "dev.meta.ai",
  baseURL: "https://api.meta.ai/v1",
};

export interface OpenAiProviderOptions {
  /** Padrão: a própria OpenAI. */
  api?: CompatibleApi;
  apiKey: string;
  model: string;
  /** Quando definido (OPENAI_EFFORT), substitui o esforço de cada skill. */
  effort?: Effort;
  timeoutMs: number;
  /** Injetável nos testes para simular a API sem rede. */
  fetch?: typeof fetch;
}

/**
 * Consumo no formato do sistema. Na OpenAI, `input_tokens` já inclui os tokens
 * lidos e gravados no cache; aqui eles ficam separados, como na Anthropic, para
 * cada parte ser cobrada pela sua tarifa.
 */
export function openAiUsage(u: ResponseUsage | null | undefined): TokenUsage {
  if (!u) return { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };
  const cacheRead = u.input_tokens_details?.cached_tokens ?? 0;
  const cacheWrite = u.input_tokens_details?.cache_write_tokens ?? 0;
  return {
    inputTokens: Math.max(0, (u.input_tokens ?? 0) - cacheRead - cacheWrite),
    outputTokens: u.output_tokens ?? 0,
    cacheReadTokens: cacheRead,
    cacheWriteTokens: cacheWrite,
  };
}

/** Converte erros do SDK em erros de integração com indicação de nova tentativa. */
export function mapOpenAiError(err: unknown, a: CompatibleApi = OPENAI_API): IntegrationError {
  if (err instanceof IntegrationError) return err;
  const fail = (message: string, retryable: boolean, providerCode: string) =>
    new IntegrationError(message, retryable, { cause: err, providerCode });
  if (err instanceof OpenAI.APIError) {
    const code = (err as { code?: string | null }).code;
    if (err.status === 402 || code === "insufficient_quota") {
      return fail(`A conta ${a.api} está sem crédito. Adicione saldo em ${a.billing}.`, false, "insufficient_quota");
    }
    if (code === "content_policy_violation" || code === "content_filter") {
      return fail("O modelo recusou a solicitação por política de uso. Revise o briefing.", false, "refused");
    }
  }
  if (err instanceof OpenAI.AuthenticationError) {
    return fail(
      `A chave da API ${a.api} foi recusada. Confira a chave do ${a.name} em Integrações (ou ${a.keyEnv} no servidor).`,
      false,
      "auth_failed",
    );
  }
  if (err instanceof OpenAI.PermissionDeniedError) {
    return fail(`A conta ${a.api} não tem permissão para este modelo ou recurso.`, false, "permission_denied");
  }
  if (err instanceof OpenAI.NotFoundError) {
    return fail(
      `Modelo não encontrado na API ${a.api}. Confira o modelo do ${a.name} em Integrações (ou ${a.modelEnv} no servidor).`,
      false,
      "not_found",
    );
  }
  if (err instanceof OpenAI.RateLimitError) {
    return fail(`Limite de requisições da API ${a.api} atingido. Nova tentativa automática.`, true, "rate_limited");
  }
  if (err instanceof OpenAI.BadRequestError) {
    return fail(`Requisição recusada pela API ${a.api}: ${err.message}`, false, "bad_request");
  }
  if (err instanceof OpenAI.InternalServerError) {
    return fail(`A API ${a.api} está temporariamente indisponível ou sobrecarregada.`, true, "provider_unavailable");
  }
  if (err instanceof OpenAI.APIConnectionTimeoutError) {
    return fail(`Tempo limite excedido na chamada à API ${a.api}.`, true, "timeout");
  }
  if (err instanceof OpenAI.APIConnectionError) {
    return fail(`Falha de conexão com a API ${a.api}.`, true, "connection_error");
  }
  if (err instanceof OpenAI.APIError) {
    return fail(`Erro da API ${a.api} (${err.status ?? "?"}).`, (err.status ?? 0) >= 500, "api_error");
  }
  return fail(`Falha inesperada ao chamar a IA: ${(err as Error)?.message ?? String(err)}`, false, "unexpected");
}

function refusalOf(res: OpenAiResponse): string | null {
  for (const item of res.output ?? []) {
    if (item.type !== "message") continue;
    for (const c of item.content) if (c.type === "refusal") return c.refusal;
  }
  return null;
}

/**
 * Provedor pela Responses API, com saída estruturada (JSON Schema em modo
 * estrito) e esforço de raciocínio: ChatGPT (OpenAI) e Muse (Meta). `store:
 * false`: as respostas não ficam guardadas na conta do provedor.
 */
export class OpenAiProvider implements AiProvider {
  readonly id: CompatibleApi["id"];
  readonly label: string;
  readonly isDemo = false;
  readonly model: string;
  private readonly api: CompatibleApi;
  private readonly client: OpenAI;

  constructor(private readonly opts: OpenAiProviderOptions) {
    this.api = opts.api ?? OPENAI_API;
    this.id = this.api.id;
    this.label = this.api.label;
    this.model = opts.model;
    this.client = new OpenAI({
      apiKey: opts.apiKey,
      // Fora da OpenAI, não envia a organização e o projeto que o SDK lê do ambiente.
      ...(this.api.baseURL ? { baseURL: this.api.baseURL, organization: null, project: null } : {}),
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
      const response = await this.client.responses.create(
        {
          model: this.model,
          instructions: req.system,
          input: [
            {
              role: "user",
              content: [
                { type: "input_text", text: req.context },
                { type: "input_text", text: req.task },
              ],
            },
          ],
          max_output_tokens: req.maxTokens ?? 16000,
          reasoning: { effort: this.opts.effort ?? req.effort ?? "medium" },
          text: {
            format: { type: "json_schema", name: "resultado", schema: toOpenAiJsonSchema(req.schema), strict: true },
          },
          store: false,
        },
        { signal: opts?.signal },
      );
      const usage = openAiUsage(response.usage);
      const model = response.model || this.model;
      // A resposta traz a versão datada do modelo (ex.: gpt-6.1-sol-2026-10-20);
      // a tarifa cadastrada é a do nome pedido.
      const billedModel = model.startsWith(`${this.model}-`) ? this.model : model;
      const billing = { usage, usageByModel: [{ model: billedModel, usage }], model };
      const refusal = refusalOf(response);
      if (refusal !== null || response.incomplete_details?.reason === "content_filter") {
        throw Object.assign(
          new IntegrationError("O modelo recusou a solicitação por política de uso. Revise o briefing.", false, {
            providerCode: "refused",
          }),
          billing,
        );
      }
      if (response.status === "incomplete" && response.incomplete_details?.reason === "max_output_tokens") {
        throw Object.assign(
          new IntegrationError("A resposta da IA foi interrompida pelo limite de tokens.", false, {
            providerCode: "max_tokens",
          }),
          billing,
        );
      }
      if (response.status === "failed") {
        throw Object.assign(
          new IntegrationError(`A API ${this.api.api} não conseguiu concluir a resposta.`, true, {
            providerCode: "failed",
          }),
          billing,
        );
      }
      let parsed: unknown = null;
      try {
        parsed = response.output_text ? JSON.parse(response.output_text) : null;
      } catch {
        parsed = null;
      }
      let validated = parsed === null ? null : req.schema.safeParse(parsed);
      // Campos opcionais chegam como null no modo estrito.
      if (validated && !validated.success) validated = req.schema.safeParse(nullsToUndefined(parsed));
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
        usageByModel: billing.usageByModel,
        model,
        provider: this.id,
        isDemo: false,
        stopReason: response.status ?? "completed",
        durationMs: Date.now() - started,
      };
    } catch (err) {
      if (err instanceof IntegrationError) throw err;
      throw mapOpenAiError(err, this.api);
    }
  }

  ping() {
    return pingProvider(this);
  }
}
