import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { MUSE_API, OpenAiProvider } from "@/server/ai/providers/openai";
import { toOpenAiJsonSchema } from "@/server/ai/json-schema";
import { copywriterSkill, editorialSkill, ideasSkill, reviewerSkill } from "@/server/skills/registry";
import { bodyOf, fakeFetch, type FakeReply } from "../support/fake-fetch";

const schema = z.object({ title: z.string(), subtitle: z.string().optional() });
const req = { system: "sistema", context: "contexto", task: "tarefa", schema, effort: "low" as const };

const answer = (text: string, extra: Record<string, unknown> = {}): FakeReply => ({
  json: {
    id: "resp_1",
    object: "response",
    created_at: 1,
    model: "muse-spark-1.3",
    status: "completed",
    incomplete_details: null,
    output: [
      {
        id: "m",
        type: "message",
        role: "assistant",
        status: "completed",
        content: [{ type: "output_text", text, annotations: [] }],
      },
    ],
    usage: {
      input_tokens: 1000,
      input_tokens_details: { cached_tokens: 400 },
      output_tokens: 200,
      output_tokens_details: { reasoning_tokens: 50 },
      total_tokens: 1200,
    },
    ...extra,
  },
});
const failure = (status: number, code: string | null): FakeReply => ({
  status,
  json: { error: { message: "x", type: "error", code, param: null } },
  headers: { "retry-after-ms": "1" },
});

function setup(...replies: FakeReply[]) {
  const net = fakeFetch([
    { method: "POST", match: /\/responses$/, reply: (_u, _i, n) => replies[Math.min(n, replies.length) - 1]! },
  ]);
  const p = new OpenAiProvider({
    api: MUSE_API,
    apiKey: "LLM_1_segredo",
    model: "muse-spark-1.3",
    timeoutMs: 10_000,
    fetch: net.fn,
  });
  return { p, calls: net.calls, error: () => p.generateStructured(req).catch((e) => e) };
}

describe("provedor Muse (API simulada)", () => {
  afterEach(() => {
    delete process.env.OPENAI_ORG_ID;
  });

  it("usa a Responses API da Meta, com esquema estrito e sem dados da conta da OpenAI", async () => {
    process.env.OPENAI_ORG_ID = "org-da-openai";
    const { p, calls } = setup(answer('{"title":"Olá","subtitle":null}'));
    const res = await p.generateStructured(req);
    expect(res).toMatchObject({ provider: "muse", model: "muse-spark-1.3", data: { title: "Olá" } });
    expect(res.usage).toEqual({ inputTokens: 600, outputTokens: 200, cacheReadTokens: 400, cacheWriteTokens: 0 });
    const headers = new Headers(calls[0]!.init.headers);
    expect(calls[0]!.url.href).toBe("https://api.meta.ai/v1/responses");
    expect(headers.get("authorization")).toBe("Bearer LLM_1_segredo");
    expect(headers.get("openai-organization")).toBeNull();
    expect(bodyOf(calls[0]!.init)).toMatchObject({
      model: "muse-spark-1.3",
      store: false,
      reasoning: { effort: "low" },
      text: { format: { type: "json_schema", strict: true } },
    });
  });

  it("recusa, corte por tokens e formato inválido", async () => {
    let e = await setup(answer("", { status: "incomplete", incomplete_details: { reason: "content_filter" } })).error();
    expect([e.code, e.retryable, e.usage.outputTokens]).toEqual(["refused", false, 200]);
    e = await setup(answer("{", { status: "incomplete", incomplete_details: { reason: "max_output_tokens" } })).error();
    expect(e.code).toBe("max_tokens");
    e = await setup(answer('{"outro":1}')).error();
    expect([e.code, e.retryable]).toEqual(["invalid_output", true]);
  });

  it("erros citam a chave e o painel da Meta, não os da OpenAI", async () => {
    const cases: Array<[FakeReply, string, boolean, RegExp]> = [
      [failure(401, "invalid_api_key"), "auth_failed", false, /Muse em Integrações \(ou MUSE_API_KEY/],
      [failure(402, null), "insufficient_quota", false, /dev\.meta\.ai/],
      [failure(403, null), "permission_denied", false, /da Meta/],
      [failure(404, "model_not_found"), "not_found", false, /MUSE_MODEL/],
      [failure(400, "content_policy_violation"), "refused", false, /política/],
      [failure(429, null), "rate_limited", true, /da Meta/],
      [failure(503, null), "provider_unavailable", true, /da Meta/],
    ];
    for (const [reply, code, retryable, text] of cases) {
      const e = await setup(reply).error();
      expect([e.code, e.retryable], code).toEqual([code, retryable]);
      expect(e.message).toMatch(text);
      expect(e.message).not.toMatch(/OpenAI|OPENAI/);
    }
  });

  it("os esquemas das skills cabem nos limites da Meta (10 níveis, sem recursão)", () => {
    const depth = (n: unknown): number => {
      if (!n || typeof n !== "object") return 0;
      if (Array.isArray(n)) return Math.max(0, ...n.map(depth));
      const { properties, items, anyOf } = n as Record<string, unknown>;
      return 1 + Math.max(depth(items), depth(anyOf), depth(Object.values((properties as object) ?? {})));
    };
    for (const s of [copywriterSkill, editorialSkill, ideasSkill, reviewerSkill]) {
      const json = toOpenAiJsonSchema(s.outputSchema as z.ZodType);
      expect(depth(json), s.id).toBeLessThanOrEqual(10);
      expect(JSON.stringify(json), s.id).not.toContain("$ref");
    }
  });
});
