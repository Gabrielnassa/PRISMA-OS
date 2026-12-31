import crypto from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { many, systemCtx, withTx } from "../../src/server/db";
import { BudgetExceededError, IntegrationError } from "../../src/server/errors";
import { runAiSkill } from "../../src/server/orchestrator";
import { ideasSkill } from "../../src/server/skills/registry";
import { listAiKeys, saveAiKey, saveAiRoute } from "../../src/server/services/ai-settings";
import { createClient } from "../../src/server/services/clients";
import { computeCostUsd, currentPrice, getCostSummary, setClientBudget } from "../../src/server/services/costs";
import { createCustomSkill, runCustomSkill } from "../../src/server/services/custom-skills";
import { getPackageOverview, setPackage, TYPICAL_PIECE_TOKENS } from "../../src/server/services/packages";
import type { AiId } from "../../src/lib/ai-catalog";
import { KEYS, restoreAi, simulateAiNetwork } from "./ai-network";
import { newOrg } from "./helpers";

afterEach(restoreAi);

const input = { objective: "engagement" as const, format: "post" as const, quantity: 3 };

async function setup(ids: AiId[], env: Record<string, string> = {}) {
  const net = simulateAiNetwork(env);
  const { owner } = await newOrg();
  for (const id of ids) await saveAiKey(owner, id, { key: KEYS[id] });
  const { id: clientId } = await createClient(owner, { name: "Padaria Aurora" });
  const run = (key?: string) => runAiSkill(ideasSkill, { auth: owner, clientId, input, idempotencyKey: key });
  const runs = () =>
    withTx(systemCtx("teste"), (tx) =>
      many<{
        id: string;
        provider: string;
        model: string;
        status: string;
        error_code: string | null;
        cost: number | null;
        fallback_of: string | null;
      }>(
        tx,
        "SELECT id, provider, model, status, error_code, cost_usd::float AS cost, fallback_of FROM ai_runs WHERE organization_id = $1 ORDER BY created_at",
        [owner.organizationId],
      ),
    );
  return { net, owner, clientId, run, runs };
}

/** Consumo da rede simulada (1000 de entrada, 500 de saída) pela tarifa vigente. */
async function expectedCost(organizationId: string, provider: string, model: string): Promise<number> {
  const price = await withTx(systemCtx("teste"), (tx) => currentPrice(tx, organizationId, provider, model));
  return computeCostUsd({ inputTokens: 1000, outputTokens: 500, cacheReadTokens: 0, cacheWriteTokens: 0 }, price!);
}

describe("IA de cada tarefa e reserva", () => {
  it.each(["anthropic", "openai", "gemini", "muse"] as const)("só com a chave de %s, ela faz tudo", async (id) => {
    const { owner, run, runs } = await setup([id]);
    const out = await run();
    expect(out).toMatchObject({ provider: id, reused: false });
    expect(out.costUsd).toBeCloseTo(await expectedCost(owner.organizationId, id, out.model), 6);
    expect(await runs()).toMatchObject([{ provider: id, status: "succeeded", fallback_of: null }]);
  });

  it("a escolha salva decide quem atende, e as skills da agência são uma tarefa só", async () => {
    const { net, owner, clientId, run } = await setup(["anthropic", "gemini", "muse"]);
    expect((await run()).provider).toBe("anthropic");
    await saveAiRoute(owner, "planner.ideas", { primary: { id: "muse", model: null }, fallback: null });
    expect((await run()).provider).toBe("muse");
    await saveAiRoute(owner, "custom", { primary: { id: "gemini", model: null }, fallback: null });
    const skill = await createCustomSkill(owner, {
      name: "Roteiro",
      description: "",
      instructions: "Escreva um roteiro curto.",
      effort: "low",
      clientId: null,
      source: "manual",
    });
    const custom = await runCustomSkill(owner, { skillId: skill.id, clientId, request: "Um roteiro" });
    expect(custom.output.result).toBe("Resultado de gemini");
    expect(net.count("gemini")).toBe(1);
  });

  it.each([
    [503, "provider_unavailable", 2],
    [429, "rate_limited", 2],
    [401, "auth_failed", 1],
    [402, "insufficient_quota", 1],
    [404, "not_found", 1],
  ])("falha %i (%s): a reserva assume e cada tentativa fica registrada", async (status, code, calls) => {
    const { net, owner, run, runs } = await setup(["anthropic", "gemini"]);
    net.behavior.anthropic = status;
    const out = await run();
    expect(out.provider).toBe("gemini");
    expect(net.count("anthropic")).toBe(calls);
    const [first, second] = await runs();
    expect(first).toMatchObject({ provider: "anthropic", status: "failed", error_code: code, cost: 0 });
    expect(second).toMatchObject({ provider: "gemini", status: "succeeded", fallback_of: first!.id });
    expect(second!.cost).toBeCloseTo(await expectedCost(owner.organizationId, "gemini", "gemini-3.8-flash"), 6);
    expect(out.costUsd).toBeCloseTo(second!.cost!, 6);
  });

  it("recusa por política e pedido inválido não passam para a reserva", async () => {
    const { net, run, runs } = await setup(["anthropic", "gemini"]);
    net.behavior.anthropic = "refuse";
    await expect(run()).rejects.toMatchObject({ code: "refused" });
    net.behavior.anthropic = 400;
    await expect(run()).rejects.toMatchObject({ code: "bad_request" });
    expect(net.count("gemini")).toBe(0);
    const all = await runs();
    expect(all.map((r) => r.status)).toEqual(["refused", "failed"]);
    // A recusa depois de processar o pedido é cobrada.
    expect(all[0]!.cost).toBeGreaterThan(0);
  });

  it("as duas caem: a mensagem conta as duas causas e vale tentar de novo se uma for passageira", async () => {
    const { net, run, runs } = await setup(["anthropic", "gemini"]);
    net.behavior.anthropic = 401;
    net.behavior.gemini = 503;
    const e = (await run().catch((x) => x)) as IntegrationError;
    expect(e).toBeInstanceOf(IntegrationError);
    expect(e.retryable).toBe(true);
    expect(e.message).toMatch(/Anthropic foi recusada.*reserva.*Gemini.*indisponível/);
    expect((await runs()).map((r) => r.status)).toEqual(["failed", "failed"]);
    net.behavior.gemini = "refuse";
    await expect(run()).rejects.toMatchObject({ code: "refused", retryable: false });
  });

  it("sem reserva escolhida, a falha aparece na hora", async () => {
    const { net, owner, run } = await setup(["anthropic", "gemini"]);
    await saveAiRoute(owner, "planner.ideas", { primary: { id: "anthropic", model: null }, fallback: null });
    net.behavior.anthropic = 503;
    await expect(run()).rejects.toMatchObject({ code: "provider_unavailable" });
    expect(net.count("gemini")).toBe(0);
  });

  it("repetir o mesmo pedido reaproveita a resposta da reserva, sem nova cobrança", async () => {
    const { net, run } = await setup(["anthropic", "gemini"]);
    net.behavior.anthropic = 503;
    const key = crypto.randomUUID();
    const first = await run(key);
    net.behavior.anthropic = "ok";
    const before = net.calls.length;
    const again = await run(key);
    expect(again).toMatchObject({ runId: first.runId, provider: "gemini", reused: true });
    expect(net.calls).toHaveLength(before);
  });

  it("a tentativa da reserva não gasta o limite por minuto da pessoa", async () => {
    const { net, run } = await setup(["anthropic", "gemini"], { GENERATION_RATE_PER_MINUTE: "2" });
    try {
      net.behavior.anthropic = 401;
      await run();
      await run();
      await expect(run()).rejects.toMatchObject({ code: "rate_limited", status: 429 });
    } finally {
      delete process.env.GENERATION_RATE_PER_MINUTE;
    }
  });

  it("o teto do cliente vale também para a reserva", async () => {
    const { net, owner, clientId, run } = await setup(["anthropic", "gemini"]);
    await run();
    await setClientBudget(owner, clientId, { monthlyLimitUsd: 0.01, alertThresholdPct: 80, hardStop: true });
    const before = net.calls.length;
    await expect(run()).rejects.toBeInstanceOf(BudgetExceededError);
    expect(net.calls).toHaveLength(before);
  });

  it("Integrações mostra a falha de conta mesmo quando a reserva atendeu; trocar a chave limpa o aviso", async () => {
    const { net, owner, run } = await setup(["anthropic", "gemini"]);
    net.behavior.anthropic = 401;
    await run();
    const problem = async () => (await listAiKeys(owner)).find((k) => k.id === "anthropic")!.problem;
    expect(await problem()).toMatch(/recusada/);
    await saveAiKey(owner, "anthropic", { key: KEYS.anthropic });
    expect(await problem()).toBeNull();
  });
});

describe("custos por IA e estimativa do pacote", () => {
  it("separa o consumo por IA e marca o que a reserva atendeu", async () => {
    const { net, owner, run } = await setup(["anthropic", "gemini"]);
    await run();
    net.behavior.anthropic = 503;
    await run();
    const s = await getCostSummary(owner);
    const claude = s.byAi.find((a) => a.provider === "anthropic")!;
    const gemini = s.byAi.find((a) => a.provider === "gemini")!;
    expect(claude).toMatchObject({ runs: 2, failed: 1, inputTokens: 1000, outputTokens: 500 });
    expect(claude.costUsd).toBeCloseTo(0.014, 6);
    expect(gemini).toMatchObject({ runs: 1, failed: 0 });
    expect(claude.costUsd + gemini.costUsd).toBeCloseTo(s.totals.costUsd, 6);
    expect(s.recent[0]).toMatchObject({ provider: "gemini", isFallback: true });
  });

  it("a estimativa usa a IA que vai escrever as peças e não a média de outro modelo", async () => {
    const { owner, clientId } = await setup(["anthropic", "gemini"]);
    await setPackage(owner, clientId, { posts: 10, carousels: 0, stories: 0, videos: 0, notes: "" });
    // Histórico caro com o Claude: 1 peça a US$ 1.
    const item = await withTx(systemCtx("teste"), async (tx) => {
      const r = await tx.query<{ id: string }>(
        `INSERT INTO content_items (organization_id, client_id, title, channel, format, objective, briefing, status, request_id, created_by)
         VALUES ($1, $2, 'Peça', 'instagram', 'post', 'engagement', '{}', 'draft', $3, $4) RETURNING id`,
        [owner.organizationId, clientId, crypto.randomUUID(), owner.userId],
      );
      await tx.query(
        `INSERT INTO ai_runs (organization_id, client_id, content_item_id, skill_id, skill_version, provider, model, status, cost_usd)
         VALUES ($1, $2, $3, 'copywriter.social', '1', 'anthropic', 'claude-opus-5-5', 'succeeded', 1)`,
        [owner.organizationId, clientId, r.rows[0]!.id],
      );
      return r.rows[0]!.id;
    });
    expect(item).toBeTruthy();
    expect((await getPackageOverview(owner, clientId)).estimate).toMatchObject({
      basis: "measured",
      perPieceUsd: 1,
      model: "claude-opus-5-5",
    });
    await saveAiRoute(owner, "copywriter.social", { primary: { id: "gemini", model: null }, fallback: null });
    const { estimate } = await getPackageOverview(owner, clientId);
    const price = await withTx(systemCtx("teste"), (tx) =>
      currentPrice(tx, owner.organizationId, "gemini", "gemini-3.8-flash"),
    );
    expect(estimate).toMatchObject({ basis: "typical", model: "gemini-3.8-flash" });
    expect(estimate.perPieceUsd).toBeCloseTo(computeCostUsd(TYPICAL_PIECE_TOKENS, price!), 3);
    // A linha editorial continua no Claude (Opus 5.5: 8000×4 + 6000×20).
    expect(estimate.planUsd).toBeCloseTo(0.152, 4);
  });
});
