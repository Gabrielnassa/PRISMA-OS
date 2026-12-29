import crypto from "node:crypto";
import { z } from "zod";
import { AI_INFO, isAiId, type AiId } from "@/lib/ai-catalog";
import { OBJECTIVES, type Objective } from "@/lib/content/document";
import { many, maybeOne, userCtx, withTx, type Queryable } from "../db";
import type { AuthContext } from "../auth/types";
import { assertCan } from "../authz/permissions";
import { aiMode } from "../ai/connections";
import { getProvidersFor, listConnectedAis } from "../ai/gateway";
import type { AiProvider } from "../ai/types";
import { slideKinds, slidePlan } from "../content/compose";
import { ConflictError, NotFoundError, ProviderNotConfiguredError, ValidationError } from "../errors";
import { assertAiAllowance, runAiSkillOn } from "../orchestrator";
import { artDirectorSkill } from "../skills/art-director";
import { CopyOutputSchema, copywriterSkill } from "../skills/copywriter";
import { IdeasOutputSchema, ideasSkill } from "../skills/ideas";
import { allowedModels } from "./ai-settings";
import { audit, userActor } from "./audit";
import { loadBrandProfile, requireClient } from "./clients";

/**
 * Comparação às cegas: o mesmo pedido em 2 ou 3 modelos conectados, pelo mesmo
 * caminho das peças (contexto do cliente, teto, custo em `ai_runs`). Quem é quem
 * só sai do servidor depois do voto.
 */

export const COMPARE_TASKS = { "copywriter.social": "Legenda de post", "planner.ideas": "Pautas" } as const;
export type CompareTask = keyof typeof COMPARE_TASKS;

const LABELS = ["A", "B", "C"] as const;
export type CandidateLabel = (typeof LABELS)[number];

export interface CompareOption {
  id: AiId;
  model: string;
  /** Modelo padrão da IA (vem marcado). */
  isDefault: boolean;
}

/** Modelos que podem ser comparados agora. Vazio sem IA conectada, em demonstração ou com a IA desligada. */
export async function listCompareOptions(auth: AuthContext): Promise<{ demo: boolean; options: CompareOption[] }> {
  assertCan(auth.role, "skills.run");
  const mode = aiMode().mode;
  if (mode !== "real") return { demo: mode === "demo", options: [] };
  const connected = await listConnectedAis(auth.organizationId);
  return {
    demo: false,
    options: connected.flatMap((c) =>
      [c.model, ...allowedModels(c.id).filter((m) => m !== c.model)].map((model) => ({
        id: c.id,
        model,
        isDefault: model === c.model,
      })),
    ),
  };
}

const RunSchema = z.object({
  /** Gerado pelo formulário: enviar duas vezes não cobra duas vezes. */
  id: z.string().uuid(),
  clientId: z.string().uuid("Selecione o cliente."),
  task: z.enum(["copywriter.social", "planner.ideas"], "Escolha a tarefa."),
  objective: z.enum(OBJECTIVES, "Escolha o objetivo."),
  text: z.string().trim().min(10, "Descreva o pedido com pelo menos 10 caracteres.").max(2000),
  candidates: z
    .array(z.object({ id: z.string(), model: z.string() }))
    .min(2, "Escolha pelo menos 2 modelos.")
    .max(3, "Escolha no máximo 3 modelos."),
});

export async function runComparison(auth: AuthContext, raw: z.input<typeof RunSchema>): Promise<{ id: string }> {
  assertCan(auth.role, "skills.run");
  const parsed = RunSchema.safeParse(raw);
  if (!parsed.success) {
    const fieldErrors: Record<string, string> = {};
    for (const i of parsed.error.issues) fieldErrors[String(i.path[0])] ??= i.message;
    throw new ValidationError("Revise o pedido.", fieldErrors);
  }
  const input = parsed.data;
  const refs = input.candidates.map((c) => {
    if (!isAiId(c.id) || !allowedModels(c.id).includes(c.model))
      throw new ValidationError("Modelo desconhecido.", { candidates: "Escolha modelos da lista." });
    return { id: c.id, model: c.model };
  });
  if (new Set(refs.map((r) => `${r.id}:${r.model}`)).size !== refs.length)
    throw new ValidationError("Escolha modelos diferentes.", { candidates: "Há modelos repetidos." });
  if (aiMode().mode !== "real") throw new ProviderNotConfiguredError("A comparação precisa de IAs conectadas.");

  const brand = await withTx(userCtx(auth.userId), async (tx) => {
    const client = await requireClient(tx, auth, input.clientId);
    if (client.status === "archived") throw new ValidationError("Cliente arquivado não recebe novos textos.");
    const done = await maybeOne(tx, "SELECT 1 FROM ai_comparisons WHERE id = $1", [input.id]);
    if (done) return null;
    await assertAiAllowance(tx, auth, input.clientId, refs.length);
    return (await loadBrandProfile(tx, input.clientId)).brand;
  });
  if (!brand) return { id: input.id };

  const providers = await getProvidersFor(auth.organizationId, refs);
  const missing = refs.find((_, i) => !providers[i]);
  if (missing) throw new ProviderNotConfiguredError(`O ${AI_INFO[missing.id].name} não está conectado.`);

  const common = {
    auth,
    clientId: input.clientId,
    idempotencyKey: `compare:${input.id}`,
    summary: { comparisonId: input.id },
  };
  const run = (provider: AiProvider): Promise<string> => {
    if (input.task === "planner.ideas") {
      return runAiSkillOn(provider, ideasSkill, {
        ...common,
        input: { objective: input.objective, format: "post", theme: input.text, quantity: 3 },
      }).then(idOf);
    }
    const art = artDirectorSkill.run({
      format: "post",
      objective: input.objective,
      segment: brand.business.segment,
      visual: brand.visual,
      handle: brand.channels.instagram,
      hasImages: false,
    });
    return runAiSkillOn(provider, copywriterSkill, {
      ...common,
      input: {
        format: "post",
        channel: "instagram",
        objective: input.objective,
        title: input.text.split("\n")[0]!.slice(0, 120),
        briefing: { text: input.text },
        templateName: art.template.name,
        templateDescription: art.template.description,
        slidePlan: slidePlan(art.template, slideKinds("post", 1), art.aspect, []),
        companyName: brand.business.companyName,
        handle: brand.channels.instagram,
      },
    }).then(idOf);
  };
  // Espera todas: uma falha inesperada não pode deixar as outras cobradas e sem registro.
  const settled = await Promise.allSettled(providers.map((p) => run(p!)));
  const rejected = settled.find((r) => r.status === "rejected");
  if (rejected) throw rejected.reason;
  const runs = settled.map((r) => (r as PromiseFulfilledResult<string>).value);

  const order = shuffled(refs.map((ref, i) => ({ ...ref, runId: runs[i]! })));
  await withTx(userCtx(auth.userId), async (tx) => {
    const created = await tx.query(
      `INSERT INTO ai_comparisons (id, organization_id, client_id, task_key, request, created_by)
       VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (id) DO NOTHING`,
      [
        input.id,
        auth.organizationId,
        input.clientId,
        input.task,
        JSON.stringify({ text: input.text, objective: input.objective }),
        auth.userId,
      ],
    );
    if (!created.rowCount) return;
    for (const [i, c] of order.entries()) {
      await tx.query(
        "INSERT INTO ai_comparison_candidates (comparison_id, label, provider, model, ai_run_id) VALUES ($1, $2, $3, $4, $5)",
        [input.id, LABELS[i], c.id, c.model, c.runId],
      );
    }
    await audit(tx, userActor(auth), {
      organizationId: auth.organizationId,
      clientId: input.clientId,
      action: "ai.comparison_created",
      entityType: "ai_comparison",
      entityId: input.id,
      metadata: { task: input.task, models: refs.map((r) => r.model).sort() },
    });
  });
  return { id: input.id };
}

const idOf = (a: { ok: true; result: { runId: string } } | { ok: false; runId: string }): string =>
  a.ok ? a.result.runId : a.runId;

/** Ordem sorteada: a letra não pode indicar a IA. */
function shuffled<T>(items: T[]): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

export type CandidateText =
  | { kind: "copy"; title: string; body: string; caption: string; hashtags: string[] }
  | { kind: "ideas"; ideas: Array<{ title: string; angle: string; hook: string }> };

export interface CandidateView {
  label: CandidateLabel;
  /** Nulo quando a IA não respondeu. */
  text: CandidateText | null;
  /** Só depois do voto (ou quando não há o que votar). */
  reveal: {
    id: AiId;
    model: string;
    costUsd: number | null;
    durationMs: number | null;
    error: string | null;
  } | null;
}

export interface ComparisonView {
  id: string;
  task: CompareTask;
  clientId: string;
  clientName: string;
  request: string;
  objective: Objective;
  createdAt: string;
  chosen: CandidateLabel | null;
  votedByName: string | null;
  /** Dá para votar: ainda sem voto e com pelo menos duas respostas. */
  canVote: boolean;
  candidates: CandidateView[];
}

interface CandidateRow {
  label: CandidateLabel;
  provider: AiId;
  model: string;
  status: string | null;
  output: unknown;
  cost: string | null;
  duration_ms: number | null;
  error_message: string | null;
}

function loadCandidates(tx: Queryable, comparisonId: string): Promise<CandidateRow[]> {
  return many<CandidateRow>(
    tx,
    `SELECT k.label, k.provider, k.model, r.status, r.output, coalesce(r.cost_usd, r.estimated_cost_usd)::text AS cost, r.duration_ms, r.error_message
     FROM ai_comparison_candidates k LEFT JOIN ai_runs r ON r.id = k.ai_run_id
     WHERE k.comparison_id = $1 ORDER BY k.label`,
    [comparisonId],
  );
}

function textOf(task: CompareTask, row: CandidateRow): CandidateText | null {
  if (row.status !== "succeeded") return null;
  if (task === "planner.ideas") {
    const out = IdeasOutputSchema.safeParse(row.output);
    if (!out.success) return null;
    return { kind: "ideas", ideas: out.data.ideas.map(({ title, angle, hook }) => ({ title, angle, hook })) };
  }
  const out = CopyOutputSchema.safeParse(row.output);
  if (!out.success) return null;
  const cover = out.data.slides[0];
  return {
    kind: "copy",
    title: cover?.title ?? "",
    body: cover?.body ?? "",
    caption: out.data.caption,
    hashtags: out.data.hashtags,
  };
}

export async function getComparison(auth: AuthContext, id: string): Promise<ComparisonView> {
  assertCan(auth.role, "skills.run");
  if (!z.string().uuid().safeParse(id).success) throw new NotFoundError("Comparação não encontrada.");
  return withTx(userCtx(auth.userId), async (tx) => {
    const c = await maybeOne<{
      id: string;
      task_key: CompareTask;
      client_id: string;
      client_name: string;
      request: { text: string; objective: Objective };
      created_at: Date;
      chosen: CandidateLabel | null;
      voted_by_name: string | null;
    }>(
      tx,
      `SELECT c.id, c.task_key, c.client_id, cl.name AS client_name, c.request, c.created_at, c.chosen, u.name AS voted_by_name
       FROM ai_comparisons c JOIN clients cl ON cl.id = c.client_id LEFT JOIN users u ON u.id = c.voted_by
       WHERE c.id = $1 AND c.organization_id = $2`,
      [id, auth.organizationId],
    );
    if (!c) throw new NotFoundError("Comparação não encontrada.");
    const rows = (await loadCandidates(tx, id)).map((row) => ({ row, text: textOf(c.task_key, row) }));
    const canVote = !c.chosen && rows.filter((r) => r.text).length >= 2;
    return {
      id: c.id,
      task: c.task_key,
      clientId: c.client_id,
      clientName: c.client_name,
      request: c.request.text,
      objective: c.request.objective,
      createdAt: c.created_at.toISOString(),
      chosen: c.chosen,
      votedByName: c.voted_by_name,
      canVote,
      candidates: rows.map(({ row, text }) => ({
        label: row.label,
        text,
        reveal: canVote
          ? null
          : {
              id: row.provider,
              model: row.model,
              costUsd: row.cost === null ? null : Number(row.cost),
              durationMs: row.duration_ms,
              error: text ? null : (row.error_message ?? "Sem resposta."),
            },
      })),
    };
  });
}

/** Registra o voto (um por comparação, definitivo) e libera a identidade das candidatas. */
export async function voteComparison(auth: AuthContext, id: string, label: string): Promise<void> {
  const view = await getComparison(auth, id);
  if (view.chosen) throw new ConflictError("Esta comparação já foi votada.");
  if (!view.canVote) throw new ConflictError("São necessárias pelo menos duas respostas para votar.");
  if (!view.candidates.some((c) => c.label === label && c.text))
    throw new ValidationError("Escolha uma das respostas.");
  await withTx(userCtx(auth.userId), async (tx) => {
    const res = await tx.query(
      `UPDATE ai_comparisons SET chosen = $3, voted_by = $4, voted_at = now()
       WHERE id = $1 AND organization_id = $2 AND chosen IS NULL`,
      [id, auth.organizationId, label, auth.userId],
    );
    if (!res.rowCount) throw new ConflictError("Esta comparação já foi votada.");
    const winner = (await loadCandidates(tx, id)).find((c) => c.label === label);
    await audit(tx, userActor(auth), {
      organizationId: auth.organizationId,
      clientId: view.clientId,
      action: "ai.comparison_voted",
      entityType: "ai_comparison",
      entityId: id,
      metadata: { task: view.task, provider: winner?.provider, model: winner?.model },
    });
  });
}

export interface TallyRow {
  task: CompareTask;
  id: AiId;
  model: string;
  wins: number;
  /** Comparações votadas em que o modelo respondeu. */
  shown: number;
  avgCostUsd: number | null;
}

export interface ComparisonListItem {
  id: string;
  task: CompareTask;
  clientName: string;
  request: string;
  createdAt: string;
  voted: boolean;
}

/** Placar por tarefa e comparações recentes, nos clientes que a pessoa acessa (RLS). */
export async function comparisonHistory(
  auth: AuthContext,
): Promise<{ tally: TallyRow[]; recent: ComparisonListItem[] }> {
  assertCan(auth.role, "skills.run");
  return withTx(userCtx(auth.userId), async (tx) => {
    const tally = await many<{
      task_key: CompareTask;
      provider: AiId;
      model: string;
      wins: number;
      shown: number;
      avg_cost: string | null;
    }>(
      tx,
      `SELECT c.task_key, k.provider, k.model, count(*) FILTER (WHERE k.label = c.chosen)::int AS wins, count(*)::int AS shown,
              avg(coalesce(r.cost_usd, r.estimated_cost_usd))::text AS avg_cost
       FROM ai_comparisons c JOIN ai_comparison_candidates k ON k.comparison_id = c.id JOIN ai_runs r ON r.id = k.ai_run_id
       WHERE c.organization_id = $1 AND c.chosen IS NOT NULL AND r.status = 'succeeded'
       GROUP BY c.task_key, k.provider, k.model
       ORDER BY c.task_key, wins DESC, shown, k.model`,
      [auth.organizationId],
    );
    const recent = await many<{
      id: string;
      task_key: CompareTask;
      client_name: string;
      text: string | null;
      created_at: Date;
      voted: boolean;
    }>(
      tx,
      `SELECT c.id, c.task_key, cl.name AS client_name, c.request->>'text' AS text, c.created_at, c.chosen IS NOT NULL AS voted
       FROM ai_comparisons c JOIN clients cl ON cl.id = c.client_id
       WHERE c.organization_id = $1 ORDER BY c.created_at DESC LIMIT 15`,
      [auth.organizationId],
    );
    return {
      tally: tally.map((r) => ({
        task: r.task_key,
        id: r.provider,
        model: r.model,
        wins: r.wins,
        shown: r.shown,
        avgCostUsd: r.avg_cost === null ? null : Number(r.avg_cost),
      })),
      recent: recent.map((r) => ({
        id: r.id,
        task: r.task_key,
        clientName: r.client_name,
        request: r.text ?? "",
        createdAt: r.created_at.toISOString(),
        voted: r.voted,
      })),
    };
  });
}
