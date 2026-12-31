import { describe, expect, it } from "vitest";
import { canFallBack, chooseChain, type ModelRef } from "@/server/ai/router";
import { AI_TASKS, findAiTask, taskForSkill, taskOrder } from "@/server/ai/tasks";
import { DEFAULT_PRICES } from "@/server/ai/pricing-defaults";
import { AI_IDS, AI_INFO, aiKeyOwner } from "@/lib/ai-catalog";

const claude: ModelRef = { id: "anthropic", model: "claude-opus-5-5" };
const gpt: ModelRef = { id: "openai", model: "gpt-6.1-sol" };
const gemini: ModelRef = { id: "gemini", model: "gemini-3.8-flash" };
const order = taskOrder("copywriter.social");
const base = { order, preferred: null, route: null };

describe("escolha da IA de cada tarefa", () => {
  it("automático: ordem sugerida só entre as conectadas, com uma reserva", () => {
    expect(chooseChain({ ...base, connected: [] })).toEqual([]);
    expect(chooseChain({ ...base, connected: [gemini] })).toEqual([gemini]);
    expect(chooseChain({ ...base, connected: [gemini, gpt, claude] })).toEqual([claude, gpt]);
    expect(chooseChain({ ...base, order: taskOrder("planner.ideas"), connected: [gemini, gpt, claude] })).toEqual([
      claude,
      gemini,
    ]);
  });

  it("AI_PROVIDER vem primeiro quando está conectada", () => {
    expect(chooseChain({ ...base, preferred: "openai", connected: [claude, gpt] })).toEqual([gpt, claude]);
    expect(chooseChain({ ...base, preferred: "muse", connected: [claude, gpt] })).toEqual([claude, gpt]);
  });

  it("escolha salva vale, com o modelo padrão quando não há um definido, e sem reserva quando pedido", () => {
    const connected = [claude, gpt, gemini];
    expect(
      chooseChain({
        ...base,
        connected,
        route: {
          primary: { id: "gemini", model: null },
          fallback: { id: "anthropic", model: "claude-haiku-5-5" },
        },
      }),
    ).toEqual([gemini, { id: "anthropic", model: "claude-haiku-5-5" }]);
    expect(
      chooseChain({ ...base, connected, route: { primary: { id: "openai", model: null }, fallback: null } }),
    ).toEqual([gpt]);
  });

  it("chave removida: a reserva assume; sem nenhuma das escolhidas, volta ao automático", () => {
    const route = { primary: { id: "muse", model: null }, fallback: { id: "gemini", model: null } } as const;
    expect(chooseChain({ ...base, connected: [claude, gemini], route })).toEqual([gemini]);
    expect(chooseChain({ ...base, connected: [claude, gpt], route })).toEqual([claude, gpt]);
  });

  it("a reserva cobre queda, limite, chave, crédito e modelo; nunca recusa nem erro do pedido", () => {
    for (const code of ["provider_unavailable", "rate_limited", "auth_failed", "insufficient_quota", "not_found"])
      expect(canFallBack(code), code).toBe(true);
    for (const code of ["refused", "bad_request", "max_tokens", "invalid_output", "unexpected"])
      expect(canFallBack(code), code).toBe(false);
  });

  it("tarefas: skills de IA do sistema, skills da agência numa só, Consultor e campanhas", () => {
    expect(AI_TASKS.map((t) => t.key)).toEqual([
      "planner.editorial",
      "planner.ideas",
      "copywriter.social",
      "quality.ai-review",
      "consultant.chat",
      "consultant.strategy",
      "consultant.creative",
      "consultant.traffic",
      "consultant.funnel",
      "consultant.report",
      "traffic.diagnosis",
      "creative.ads",
      "custom",
    ]);
    expect(taskForSkill("custom:123")).toBe("custom");
    expect(taskForSkill("traffic.diagnosis")).toBe("traffic.diagnosis");
    expect(findAiTask("traffic.diagnosis")).toMatchObject({ key: "traffic.diagnosis" });
    expect(findAiTask("art-director.rules")).toBeNull();
    expect(findAiTask("qualquer")).toBeNull();
  });
});

describe("catálogo de IAs", () => {
  it("todo modelo oferecido tem tarifa, e as duas do Gemini têm vigência fixa", () => {
    for (const id of AI_IDS)
      for (const m of AI_INFO[id].models)
        expect(
          DEFAULT_PRICES.some((p) => p.provider === id && p.model === m.id),
          m.id,
        ).toBe(true);
    const g = DEFAULT_PRICES.filter((p) => p.model === "gemini-3.8-flash");
    expect(g.map((p) => [p.inputUsdPerMtok, p.outputUsdPerMtok, p.effectiveFrom])).toEqual([
      ["0.75", "3.75", "2026-01-01T00:00:00Z"],
      ["1.50", "7.50", "2027-01-01T00:00:00Z"],
    ]);
  });

  it("reconhece de quem é a chave pelo começo", () => {
    expect(aiKeyOwner("sk-ant-api03-x")).toBe("anthropic");
    expect(aiKeyOwner("sk-proj-x")).toBe("openai");
    expect(aiKeyOwner("AIzaSyX")).toBe("gemini");
    expect(aiKeyOwner("LLM_1_x")).toBe("muse");
    expect(aiKeyOwner("outra")).toBeNull();
  });
});
