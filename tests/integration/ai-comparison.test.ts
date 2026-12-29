import crypto from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { many, systemCtx, userCtx, withTx } from "../../src/server/db";
import { BudgetExceededError, ConflictError, ForbiddenError, NotFoundError } from "../../src/server/errors";
import {
  comparisonHistory,
  getComparison,
  listCompareOptions,
  runComparison,
  voteComparison,
  type CompareTask,
} from "../../src/server/services/ai-comparisons";
import { saveAiKey } from "../../src/server/services/ai-settings";
import { createClient } from "../../src/server/services/clients";
import { setClientBudget } from "../../src/server/services/costs";
import { deleteClient } from "../../src/server/services/deletion";
import { updateMember } from "../../src/server/services/users";
import type { AiId } from "../../src/lib/ai-catalog";
import { KEYS, restoreAi, simulateAiNetwork } from "./ai-network";
import { addMember, newOrg } from "./helpers";

afterEach(restoreAi);

const MODELS = {
  anthropic: "claude-opus-5-5",
  openai: "gpt-6.1-sol",
  gemini: "gemini-3.8-flash",
  muse: "muse-spark-1.3",
} as const;

async function setup(ids: AiId[] = ["anthropic", "gemini", "muse"]) {
  const net = simulateAiNetwork();
  const { owner } = await newOrg();
  for (const id of ids) await saveAiKey(owner, id, { key: KEYS[id] });
  const { id: clientId } = await createClient(owner, { name: "Padaria Aurora" });
  const editor = await addMember(owner, "editor");
  await updateMember(owner, editor.userId, { role: "editor", isActive: true, clientIds: [clientId] });
  const request = (over: Partial<Parameters<typeof runComparison>[1]> = {}) => ({
    id: crypto.randomUUID(),
    clientId,
    task: "copywriter.social" as CompareTask,
    objective: "engagement" as const,
    text: "Um post sobre os bastidores do café.",
    candidates: ids.slice(0, 3).map((id) => ({ id, model: MODELS[id] })),
    ...over,
  });
  return { net, owner, editor, clientId, request };
}

/** Nada na resposta antes do voto pode dizer quem é quem. */
const IDENTITY = /anthropic|claude|openai|gpt|gemini-3|muse-spark|costUsd|durationMs/i;

describe("comparar IAs às cegas", () => {
  it("roda o mesmo pedido nas três, esconde quem é quem até o voto e conta no placar", async () => {
    const { net, editor, request } = await setup();
    const { id } = await runComparison(editor, request());
    expect(net.calls).toHaveLength(3);

    const blind = await getComparison(editor, id);
    expect(blind.canVote).toBe(true);
    expect(blind.candidates.map((c) => c.label)).toEqual(["A", "B", "C"]);
    expect(blind.candidates.every((c) => c.reveal === null && c.text)).toBe(true);
    // O texto simulado cita a IA de propósito; o resto da resposta não pode citar.
    expect(JSON.stringify({ ...blind, candidates: blind.candidates.map((c) => ({ ...c, text: null })) })).not.toMatch(
      IDENTITY,
    );

    await voteComparison(editor, id, "B");
    const open = await getComparison(editor, id);
    expect(open).toMatchObject({ chosen: "B", canVote: false, votedByName: editor.userName });
    expect(open.candidates.map((c) => c.reveal!.id).sort()).toEqual(["anthropic", "gemini", "muse"]);
    for (const c of open.candidates) {
      // A letra aponta para o texto da própria IA.
      expect(c.text).toMatchObject({ kind: "copy", caption: `Legenda de ${c.reveal!.id}` });
      expect(c.reveal!.costUsd).toBeGreaterThan(0);
    }
    const winner = open.candidates.find((c) => c.label === "B")!.reveal!;
    const { tally, recent } = await comparisonHistory(editor);
    expect(tally).toHaveLength(3);
    expect(tally[0]).toMatchObject({ task: "copywriter.social", id: winner.id, wins: 1, shown: 1 });
    expect(tally[0]!.avgCostUsd).toBeCloseTo(winner.costUsd!, 6);
    expect(tally.slice(1).every((t) => t.wins === 0 && t.shown === 1)).toBe(true);
    expect(recent[0]).toMatchObject({ id, voted: true });

    await expect(voteComparison(editor, id, "A")).rejects.toBeInstanceOf(ConflictError);
  });

  it("compara pautas e modelos da mesma IA (uma chave só)", async () => {
    const { owner, request } = await setup(["anthropic"]);
    const { options } = await listCompareOptions(owner);
    expect(options.map((o) => o.model)).toEqual([
      "claude-opus-5-5",
      "claude-opus-5-6",
      "claude-sonnet-5-6",
      "claude-haiku-5-5",
    ]);
    const { id } = await runComparison(
      owner,
      request({
        task: "planner.ideas",
        candidates: [
          { id: "anthropic", model: "claude-opus-5-6" },
          { id: "anthropic", model: "claude-haiku-5-5" },
        ],
      }),
    );
    const v = await getComparison(owner, id);
    expect(v.candidates).toHaveLength(2);
    expect(v.candidates[0]!.text).toMatchObject({ kind: "ideas" });
  });

  it("enviar duas vezes o mesmo formulário não cobra de novo", async () => {
    const { net, owner, request } = await setup();
    const r = request();
    await runComparison(owner, r);
    await runComparison(owner, r);
    expect(net.calls).toHaveLength(3);
  });

  it("uma IA fora do ar não derruba a comparação, e não há reserva; com uma resposta só, não há voto", async () => {
    const { net, owner, request } = await setup();
    net.behavior.muse = 503;
    let v = await getComparison(owner, (await runComparison(owner, request())).id);
    expect(v.canVote).toBe(true);
    const silent = v.candidates.find((c) => !c.text)!;
    expect(silent.reveal).toBeNull();
    await expect(voteComparison(owner, v.id, silent.label)).rejects.toThrow(/Escolha uma das respostas/);

    net.behavior.gemini = 401;
    v = await getComparison(owner, (await runComparison(owner, request())).id);
    expect(v.canVote).toBe(false);
    expect(v.candidates.filter((c) => c.reveal!.error)).toHaveLength(2);
    await expect(voteComparison(owner, v.id, "A")).rejects.toThrow(/duas respostas/);
  });

  it("respeita o teto do cliente e a quantidade de modelos antes de gastar", async () => {
    const { net, owner, clientId, request } = await setup();
    await expect(runComparison(owner, request({ candidates: request().candidates.slice(0, 1) }))).rejects.toMatchObject(
      { fieldErrors: { candidates: expect.stringMatching(/pelo menos 2/) } },
    );
    const same = request().candidates[0]!;
    await expect(runComparison(owner, request({ candidates: [same, same] }))).rejects.toThrow(/diferentes/);
    await expect(
      runComparison(owner, request({ candidates: [same, { id: "openai", model: "gpt-6.1-sol" }] })),
    ).rejects.toThrow(/ChatGPT não está conectado/);
    await expect(
      runComparison(owner, request({ candidates: [same, { id: "openai", model: "inventado" }] })),
    ).rejects.toThrow(/Modelo desconhecido/);
    await setClientBudget(owner, clientId, { monthlyLimitUsd: 0, alertThresholdPct: 80, hardStop: true });
    await expect(runComparison(owner, request())).rejects.toBeInstanceOf(BudgetExceededError);
    expect(net.calls).toHaveLength(0);
  });

  it("só quem cria conteúdo compara, e cada um só vê os clientes que acessa", async () => {
    const { owner, editor, request } = await setup();
    const reviewer = await addMember(owner, "reviewer");
    await expect(runComparison(reviewer, request())).rejects.toBeInstanceOf(ForbiddenError);
    await expect(comparisonHistory(reviewer)).rejects.toBeInstanceOf(ForbiddenError);

    const other = await createClient(owner, { name: "Outro cliente" });
    await expect(runComparison(editor, request({ clientId: other.id }))).rejects.toBeInstanceOf(NotFoundError);
    const { id } = await runComparison(owner, request({ clientId: other.id }));
    await expect(getComparison(editor, id)).rejects.toBeInstanceOf(NotFoundError);
    await expect(voteComparison(editor, id, "A")).rejects.toBeInstanceOf(NotFoundError);
    await voteComparison(owner, id, "A");
    expect(await comparisonHistory(editor)).toEqual({ tally: [], recent: [] });

    // Outra organização não vê nada, nem direto no banco.
    const stranger = (await newOrg("B")).owner;
    await expect(getComparison(stranger, id)).rejects.toBeInstanceOf(NotFoundError);
    for (const table of ["ai_comparisons", "ai_comparison_candidates"]) {
      const rows = await withTx(userCtx(stranger.userId), (tx) => many(tx, `SELECT * FROM ${table}`));
      expect(rows, table).toEqual([]);
    }
  });

  it("sem IA ou em demonstração não há o que comparar, e nada é simulado", async () => {
    const { owner, request } = await setup([]);
    expect(await listCompareOptions(owner)).toEqual({ demo: false, options: [] });
    simulateAiNetwork({ AI_PROVIDER: "demo" });
    expect(await listCompareOptions(owner)).toEqual({ demo: true, options: [] });
    await expect(
      runComparison(
        owner,
        request({
          candidates: [
            { id: "anthropic", model: "claude-opus-5-5" },
            { id: "gemini", model: "gemini-3.8-flash" },
          ],
        }),
      ),
    ).rejects.toThrow(/IAs conectadas/);
  });

  it("excluir o cliente apaga as comparações dele e mantém o custo nos totais", async () => {
    const { owner, clientId, request } = await setup();
    await runComparison(owner, request());
    await deleteClient(owner, clientId, "Padaria Aurora");
    const rows = await withTx(systemCtx("teste"), (tx) =>
      many<{ comparisons: number; runs: number; texts: number }>(
        tx,
        `SELECT (SELECT count(*)::int FROM ai_comparisons WHERE organization_id = $1) AS comparisons,
                (SELECT count(*)::int FROM ai_runs WHERE organization_id = $1 AND cost_usd > 0) AS runs,
                (SELECT count(*)::int FROM ai_runs WHERE organization_id = $1 AND output IS NOT NULL) AS texts`,
        [owner.organizationId],
      ),
    );
    expect(rows[0]).toEqual({ comparisons: 0, runs: 3, texts: 0 });
  });
});
