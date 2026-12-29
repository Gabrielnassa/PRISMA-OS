import { AI_IDS, AI_INFO, type AiId } from "../../src/lib/ai-catalog";
import { setAiFetchOverride, setProviderOverride } from "../../src/server/ai/gateway";
import { resetEnvCache } from "../../src/server/env";
import { copywriterSkill, ideasSkill } from "../../src/server/skills/registry";
import { fakeFetch, type FakeCall, type FakeReply } from "../support/fake-fetch";

/** Chaves com o formato de cada IA. */
export const KEYS: Record<AiId, string> = {
  anthropic: "sk-ant-api03-chave-de-teste-ANTH",
  openai: "sk-proj-chave-de-teste-OPEN",
  gemini: "AIzaChaveDeTesteDoGeminiGEMI",
  muse: "LLM_123_chave-de-teste-MUSE",
};

const HOSTS: Record<AiId, string> = {
  anthropic: "api.anthropic.com",
  openai: "api.openai.com",
  gemini: "generativelanguage.googleapis.com",
  muse: "api.meta.ai",
};

/** O que cada IA simulada faz: responde, ou falha com um status HTTP; `refuse` = recusa por política. */
export type Behavior = "ok" | "refuse" | number;

/** Consumo igual em todas: 1000 de entrada e 500 de saída. */
function reply(id: AiId, model: string, text: string, refuse: boolean): FakeReply {
  if (id === "anthropic")
    return {
      json: {
        id: "msg",
        type: "message",
        role: "assistant",
        model,
        content: refuse ? [] : [{ type: "text", text }],
        stop_reason: refuse ? "refusal" : "end_turn",
        stop_sequence: null,
        usage: { input_tokens: 1000, output_tokens: 500, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
      },
    };
  if (id === "gemini")
    return {
      json: {
        candidates: [{ content: { parts: [{ text }] }, finishReason: refuse ? "SAFETY" : "STOP" }],
        usageMetadata: { promptTokenCount: 1000, candidatesTokenCount: 400, thoughtsTokenCount: 100 },
        modelVersion: model,
      },
    };
  return {
    json: {
      id: "resp",
      object: "response",
      created_at: 1,
      model,
      status: "completed",
      incomplete_details: null,
      output: [
        {
          id: "m",
          type: "message",
          role: "assistant",
          status: "completed",
          content: refuse
            ? [{ type: "refusal", refusal: "Não posso." }]
            : [{ type: "output_text", text, annotations: [] }],
        },
      ],
      usage: { input_tokens: 1000, output_tokens: 500, total_tokens: 1500 },
    },
  };
}

function output(id: AiId, schema: string): string {
  if (schema.includes('"ideas"')) {
    const ideas = ideasSkill.demo({
      objective: "engagement",
      format: "post",
      theme: `Pauta de ${id}`,
      quantity: 3,
      recentTitles: [],
    });
    return JSON.stringify(ideas);
  }
  if (schema.includes('"caption"')) {
    const copy = copywriterSkill.demo({
      format: "post",
      channel: "instagram",
      objective: "engagement",
      title: `Título de ${id}`,
      briefing: { text: "Texto base.", audience: "", offer: "", cta: "", keyMessages: "" },
      templateName: "t",
      templateDescription: "d",
      slidePlan: [{ kind: "cover", limits: { title: 60 } }],
      companyName: "",
      handle: "",
    });
    return JSON.stringify({ ...copy, caption: `Legenda de ${id}` });
  }
  if (schema.includes('"ok"')) return '{"ok":true}';
  return JSON.stringify({ result: `Resultado de ${id}`, assumptions: [] });
}

export interface AiNetwork {
  calls: FakeCall[];
  behavior: Record<AiId, Behavior>;
  /** Quantas chamadas chegaram a cada IA. */
  count(id: AiId): number;
}

const ENV = ["AI_PROVIDER", "NODE_ENV", ...AI_IDS.flatMap((id) => [AI_INFO[id].keyEnv, AI_INFO[id].modelEnv])] as const;

/**
 * Usa os provedores de verdade com a rede simulada. `env`: variáveis do servidor
 * (sem AI_PROVIDER, vale a escolha automática). Desfaça com `restoreAi`.
 */
export function simulateAiNetwork(env: Partial<Record<string, string>> = {}): AiNetwork {
  for (const k of ENV) if (k !== "NODE_ENV") delete process.env[k];
  Object.assign(process.env, env);
  resetEnvCache();
  setProviderOverride(undefined);
  const behavior: Record<AiId, Behavior> = { anthropic: "ok", openai: "ok", gemini: "ok", muse: "ok" };
  const net = fakeFetch(
    AI_IDS.map((id) => ({
      method: "POST",
      match: new RegExp(`^https://${HOSTS[id].replaceAll(".", "\\.")}/`),
      reply: (url, init) => {
        const b = behavior[id];
        if (typeof b === "number")
          return {
            status: b,
            json: { error: { type: "error", code: null, message: "falha simulada" } },
            headers: { "retry-after-ms": "1" },
          };
        const body = JSON.parse(String(init.body)) as { model?: string };
        const model = body.model ?? /models\/([^:]+):/.exec(url.href)![1]!;
        return reply(id, model, output(id, String(init.body)), b === "refuse");
      },
    })),
  );
  setAiFetchOverride(net.fn);
  return {
    calls: net.calls,
    behavior,
    count: (id) => net.calls.filter((c) => c.url.hostname === HOSTS[id]).length,
  };
}

const saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));

export function restoreAi(): void {
  for (const k of ENV) {
    if (saved[k] === undefined) delete process.env[k];
    else (process.env as Record<string, string>)[k] = saved[k];
  }
  resetEnvCache();
  setAiFetchOverride(undefined);
}
