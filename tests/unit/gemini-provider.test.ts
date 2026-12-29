import { describe, expect, it } from "vitest";
import { z } from "zod";
import { GeminiProvider, geminiUsage } from "@/server/ai/providers/gemini";
import { toGeminiJsonSchema } from "@/server/ai/json-schema";
import { IntegrationError } from "@/server/errors";
import { bodyOf, fakeFetch, type FakeReply } from "../support/fake-fetch";

const KEY = "AIza-chave-de-teste-123";
const schema = z.object({ title: z.string(), subtitle: z.string().optional() });
const req = { system: "sistema", context: "contexto do cliente", task: "tarefa", schema, effort: "medium" as const };

/** Resposta no formato de generateContent. */
const answer = (text: string, extra: Record<string, unknown> = {}, finishReason = "STOP"): FakeReply => ({
  json: {
    candidates: [
      { content: { role: "model", parts: [{ text: "raciocínio", thought: true }, { text }] }, finishReason },
    ],
    usageMetadata: {
      promptTokenCount: 1200,
      cachedContentTokenCount: 200,
      candidatesTokenCount: 300,
      thoughtsTokenCount: 120,
      totalTokenCount: 1620,
    },
    modelVersion: "gemini-3.8-flash-001",
    ...extra,
  },
});
const failure = (status: number, message = "x", reason?: string): FakeReply => ({
  status,
  json: { error: { code: status, message, status: "X", details: reason ? [{ reason }] : [] } },
});

function setup(...replies: FakeReply[]) {
  const net = fakeFetch([
    { method: "POST", match: /generateContent$/, reply: (_u, _i, n) => replies[Math.min(n, replies.length) - 1]! },
  ]);
  const p = new GeminiProvider({
    apiKey: KEY,
    model: "gemini-3.8-flash",
    timeoutMs: 10_000,
    fetch: net.fn,
    retryDelayMs: 1,
  });
  return { p, calls: net.calls, error: () => p.generateStructured(req).catch((e) => e) };
}

describe("provedor Gemini (API simulada)", () => {
  it("envia generateContent com esquema, raciocínio e chave no cabeçalho, sem guardar o pedido", async () => {
    const { p, calls } = setup(answer('{"title":"Olá"}'));
    const res = await p.generateStructured(req);
    expect(res.data).toEqual({ title: "Olá" });
    expect(res.provider).toBe("gemini");
    // Cache separado da entrada; raciocínio cobrado como saída.
    expect(res.usage).toEqual({ inputTokens: 1000, outputTokens: 420, cacheReadTokens: 200, cacheWriteTokens: 0 });
    // A tarifa é a do nome pedido, não a da versão devolvida.
    expect(res.model).toBe("gemini-3.8-flash-001");
    expect(res.usageByModel[0]!.model).toBe("gemini-3.8-flash");

    const { url, init } = calls[0]!;
    expect(url.href).toBe("https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash:generateContent");
    expect(url.href).not.toContain(KEY);
    expect(new Headers(init.headers).get("x-goog-api-key")).toBe(KEY);
    expect(init.redirect).toBe("error");
    expect(bodyOf(init)).toMatchObject({
      systemInstruction: { parts: [{ text: "sistema" }] },
      contents: [{ role: "user", parts: [{ text: "contexto do cliente" }, { text: "tarefa" }] }],
      store: false,
      generationConfig: {
        maxOutputTokens: 16000,
        thinkingConfig: { thinkingLevel: "MEDIUM" },
        responseFormat: { text: { mimeType: "APPLICATION_JSON", schema: { type: "object", required: ["title"] } } },
      },
    });
  });

  it("esforço acima de alto usa o maior nível que o modelo aceita", async () => {
    const { p, calls } = setup(answer('{"title":"a"}'));
    await p.generateStructured({ ...req, effort: "max" });
    expect(bodyOf(calls[0]!.init)).toMatchObject({
      generationConfig: { thinkingConfig: { thinkingLevel: "HIGH" } },
    });
  });

  it("recusa no pedido ou na resposta não tenta de novo e registra o consumo", async () => {
    const blocked = setup({
      json: { promptFeedback: { blockReason: "PROHIBITED_CONTENT" }, usageMetadata: { promptTokenCount: 50 } },
    });
    let e = await blocked.error();
    expect([e.code, e.retryable, e.usage.inputTokens]).toEqual(["refused", false, 50]);
    expect(blocked.calls).toHaveLength(1);
    e = await setup(answer("", {}, "SAFETY")).error();
    expect([e.code, e.retryable, e.usage.outputTokens]).toEqual(["refused", false, 420]);
  });

  it("corte por tokens, formato inválido e resposta sem candidata", async () => {
    let e = await setup(answer('{"title":"inc', {}, "MAX_TOKENS")).error();
    expect([e.code, e.retryable]).toEqual(["max_tokens", false]);
    for (const text of ['{"outro":1}', "não é json"]) {
      e = await setup(answer(text)).error();
      expect([e.code, e.retryable, e.usage.inputTokens]).toEqual(["invalid_output", true, 1000]);
    }
    e = await setup({ json: { candidates: [] } }).error();
    expect([e.code, e.retryable]).toEqual(["failed", true]);
  });

  it("classifica os erros HTTP e repete só os passageiros", async () => {
    const cases: Array<[FakeReply, string, boolean, number]> = [
      // Chave inválida: a API responde 400 com este motivo.
      [failure(400, "API key not valid. Please pass a valid API key.", "API_KEY_INVALID"), "auth_failed", false, 1],
      [failure(401), "auth_failed", false, 1],
      [failure(402), "insufficient_quota", false, 1],
      [failure(403), "permission_denied", false, 1],
      [failure(404), "not_found", false, 1],
      [failure(400, "campo inválido"), "bad_request", false, 1],
      [failure(429), "rate_limited", true, 2],
      [failure(429, "Your prepayment credits are depleted."), "insufficient_quota", false, 1],
      [failure(503), "provider_unavailable", true, 2],
      [{ status: 502, text: "<html>" }, "provider_unavailable", true, 2],
    ];
    for (const [reply, code, retryable, calls] of cases) {
      const s = setup(reply);
      const e = await s.error();
      expect(e).toBeInstanceOf(IntegrationError);
      expect([e.code, e.retryable, s.calls.length], code).toEqual([code, retryable, calls]);
      expect(`${e.message} ${(e.cause as Error)?.message}`).not.toContain(KEY);
    }
  });

  it("falha passageira seguida de sucesso; espera longa pedida pela API não segura a chamada", async () => {
    const ok = setup(failure(503), answer('{"title":"a"}'));
    expect((await ok.p.generateStructured(req)).data.title).toBe("a");
    const busy = setup({ ...failure(429), headers: { "retry-after": "60" } });
    expect((await busy.error()).code).toBe("rate_limited");
    expect(busy.calls).toHaveLength(1);
  });

  it("queda de conexão e tempo limite", async () => {
    const make = (err: Error) =>
      new GeminiProvider({
        apiKey: KEY,
        model: "gemini-3.8-flash",
        timeoutMs: 10_000,
        retryDelayMs: 1,
        fetch: (async () => {
          throw err;
        }) as typeof fetch,
      })
        .generateStructured(req)
        .catch((e) => e);
    expect((await make(new TypeError("fetch failed"))).code).toBe("connection_error");
    expect((await make(new DOMException("tempo", "TimeoutError"))).code).toBe("timeout");
  });

  it("teste de conexão devolve o motivo da falha", async () => {
    expect(await setup(answer('{"ok":true}')).p.ping()).toMatchObject({ ok: true });
    expect(await setup(failure(401)).p.ping()).toMatchObject({
      ok: false,
      detail: expect.stringMatching(/GEMINI_API_KEY/),
    });
  });

  it("esquema: valor fixo vira lista de um item e formatos não aceitos saem", () => {
    const out = toGeminiJsonSchema(
      z.object({ kind: z.literal("post"), site: z.url(), day: z.iso.date(), tags: z.array(z.literal("a")) }),
    ) as { properties: Record<string, Record<string, unknown>> };
    expect(out.properties.kind).toEqual({ type: "string", enum: ["post"] });
    expect(out.properties.site).toEqual({ type: "string" });
    expect(out.properties.day).toEqual({ type: "string", format: "date" });
    expect(out.properties.tags!.items).toEqual({ type: "string", enum: ["a"] });
  });

  it("consumo ausente não quebra", () => {
    expect(geminiUsage(undefined)).toEqual({
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
    });
  });
});
