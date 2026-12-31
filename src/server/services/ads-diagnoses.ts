import { z } from "zod";
import { many, maybeOne, systemCtx, userCtx, withTx } from "../db";
import type { AuthContext } from "../auth/types";
import { assertCan } from "../authz/permissions";
import { IntegrationError, NotFoundError, ProviderNotConfiguredError } from "../errors";
import { getProvider } from "../ai/gateway";
import { runAiSkill } from "../orchestrator";
import { buildTrafficInput, trafficDiagnosisSkill, type TrafficDiagnosisOutput } from "../skills/traffic-diagnosis";
import { dateInTimeZone } from "@/lib/ads/dates";
import { PLATFORM_INFO, type AdPlatform } from "@/lib/ads/platforms";
import { isResultType, OBJECTIVE_LABELS, type ResultType } from "@/lib/ads/results";
import {
  ACTION_LABELS,
  VERDICT_LABELS,
  type ActionType,
  type Basis,
  type Evaluation,
  type Signal,
  type Verdict,
} from "@/lib/ads/verdict";
import {
  accountDaysByType,
  evaluateEntity,
  evaluationSince,
  loadDays,
  loadEntities,
  loadGoals,
  loadPacing,
  type AccountContext,
} from "./ads-data";
import { audit, userActor } from "./audit";

/** Diagnóstico das campanhas: cálculo por regras, situação (feito ou descartado) e a explicação da IA. */

export type DiagnosisStatus = "open" | "done" | "dismissed";
export const DIAGNOSIS_STATUS_LABELS: Record<DiagnosisStatus, string> = {
  open: "Em aberto",
  done: "Feito",
  dismissed: "Descartado",
};

/** Dias em que uma recomendação já tratada não volta a aparecer em aberto (o tempo de fazer efeito). */
const HANDLED_DAYS = 3;

export interface DiagnosisAi extends TrafficDiagnosisOutput {
  isDemo: boolean;
  model: string;
  at: string;
}

export interface Diagnosis {
  id: string;
  clientId: string;
  entityId: string;
  date: string;
  verdict: Verdict;
  basis: Basis;
  summary: string;
  signals: Signal[];
  numbers: Evaluation["numbers"];
  action: ActionType;
  recommendation: string;
  status: DiagnosisStatus;
  actedByName: string | null;
  actedAt: string | null;
  ai: DiagnosisAi | null;
}

type DiagnosisRow = {
  id: string;
  client_id: string;
  entity_id: string;
  date: string;
  verdict: Verdict;
  basis: Basis;
  summary: string;
  signals: Signal[];
  numbers: Evaluation["numbers"];
  action: ActionType;
  recommendation: string;
  status: DiagnosisStatus;
  acted_by_name: string | null;
  acted_at: Date | null;
  ai: DiagnosisAi | null;
};

const SELECT = `SELECT d.id, d.client_id, d.entity_id, d.date::text AS date, d.verdict, d.basis, d.summary, d.signals, d.numbers, d.action, d.recommendation,
  d.status, u.name AS acted_by_name, d.acted_at, d.ai FROM ad_diagnoses d LEFT JOIN users u ON u.id = d.acted_by`;

const map = (r: DiagnosisRow): Diagnosis => ({
  id: r.id,
  clientId: r.client_id,
  entityId: r.entity_id,
  date: r.date,
  verdict: r.verdict,
  basis: r.basis,
  summary: r.summary,
  signals: r.signals,
  numbers: r.numbers,
  action: r.action,
  recommendation: r.recommendation,
  status: r.status,
  actedByName: r.acted_by_name,
  actedAt: r.acted_at?.toISOString() ?? null,
  ai: r.ai,
});

/**
 * Calcula e grava o diagnóstico das campanhas de uma conta (as ativas e as que
 * gastaram no período). Refazer no mesmo dia atualiza a mesma linha: a decisão
 * da equipe continua valendo enquanto a recomendação for a mesma.
 */
export async function diagnoseAccount(accountId: string, now = new Date()): Promise<number> {
  return withTx(systemCtx("ads.diagnose"), async (tx) => {
    const account = await maybeOne<{
      organization_id: string;
      client_id: string;
      platform: AdPlatform;
      currency: string;
      timezone: string;
    }>(tx, "SELECT organization_id, client_id, platform, currency, timezone FROM ad_accounts WHERE id = $1", [
      accountId,
    ]);
    if (!account) return 0;
    const { goal, thresholds } = await loadGoals(tx, account.client_id);
    const today = dateInTimeZone(now, account.timezone);
    const entities = await loadEntities(tx, accountId);
    const days = await loadDays(
      tx,
      entities.filter((e) => e.level !== "ad").map((e) => e.id),
      evaluationSince(today, thresholds),
    );
    const campaigns = entities.filter((e) => e.level === "campaign");
    const ctx: AccountContext = {
      platform: account.platform,
      today,
      currency: account.currency,
      goal,
      thresholds,
      pacing: await loadPacing(tx, account.client_id, now),
      accountDays: accountDaysByType(campaigns, days),
    };
    const rows = campaigns
      .map((c) => ({ c, e: evaluateEntity(c, entities, days, ctx) }))
      .filter(({ c, e }) => c.effectiveStatus === "ACTIVE" || e.numbers.current.spend > 0);
    for (const { c, e } of rows) {
      await tx.query(
        `INSERT INTO ad_diagnoses AS d (organization_id, client_id, entity_id, date, verdict, basis, summary, signals, numbers, action, recommendation, status, acted_by, acted_at)
         SELECT $1, $2, $3, $4::date, $5, $6, $7, $8, $9, $10, $11, coalesce(p.status, 'open'), p.acted_by, p.acted_at
         FROM (SELECT 1) one LEFT JOIN LATERAL (
           SELECT h.status, h.acted_by, h.acted_at FROM ad_diagnoses h
           WHERE h.entity_id = $3 AND h.date < $4::date AND h.status <> 'open' AND h.action = $10 AND h.verdict = $5
             AND h.acted_at > $12::timestamptz - make_interval(days => $13)
           ORDER BY h.date DESC LIMIT 1
         ) p ON true
         ON CONFLICT (entity_id, date) DO UPDATE SET
           verdict = EXCLUDED.verdict, basis = EXCLUDED.basis, summary = EXCLUDED.summary, signals = EXCLUDED.signals, numbers = EXCLUDED.numbers,
           action = EXCLUDED.action, recommendation = EXCLUDED.recommendation,
           ai = CASE WHEN d.summary = EXCLUDED.summary AND d.signals = EXCLUDED.signals THEN d.ai END,
           status = CASE WHEN d.action = EXCLUDED.action AND d.verdict = EXCLUDED.verdict THEN d.status ELSE 'open' END,
           acted_by = CASE WHEN d.action = EXCLUDED.action AND d.verdict = EXCLUDED.verdict THEN d.acted_by END,
           acted_at = CASE WHEN d.action = EXCLUDED.action AND d.verdict = EXCLUDED.verdict THEN d.acted_at END`,
        [
          account.organization_id,
          account.client_id,
          c.id,
          e.date,
          e.verdict,
          e.basis,
          e.summary,
          JSON.stringify(e.signals),
          JSON.stringify(e.numbers),
          e.action,
          e.recommendation,
          now.toISOString(),
          HANDLED_DAYS,
        ],
      );
    }
    return rows.length;
  });
}

async function requireDiagnosis(auth: AuthContext, id: string): Promise<DiagnosisRow> {
  if (!z.string().uuid().safeParse(id).success) throw new NotFoundError("Diagnóstico não encontrado.");
  const row = await withTx(userCtx(auth.userId), (tx) =>
    maybeOne<DiagnosisRow>(tx, `${SELECT} WHERE d.id = $1 AND d.organization_id = $2`, [id, auth.organizationId]),
  );
  if (!row) throw new NotFoundError("Diagnóstico não encontrado.");
  return row;
}

/** Diagnósticos de uma campanha, do mais novo para o mais antigo. */
export async function listDiagnoses(auth: AuthContext, campaignId: string, limit = 14): Promise<Diagnosis[]> {
  assertCan(auth.role, "ads.view");
  if (!z.string().uuid().safeParse(campaignId).success) throw new NotFoundError("Campanha não encontrada.");
  return withTx(userCtx(auth.userId), async (tx) =>
    (
      await many<DiagnosisRow>(
        tx,
        `${SELECT} WHERE d.entity_id = $1 AND d.organization_id = $2 ORDER BY d.date DESC LIMIT $3`,
        [campaignId, auth.organizationId, Math.min(limit, 90)],
      )
    ).map(map),
  );
}

export interface OpenDiagnosis extends Diagnosis {
  clientName: string;
  campaignName: string;
}

/**
 * O que pede ação agora: o último diagnóstico de cada campanha, ainda em
 * aberto, com veredito ruim ou atenção (os ruins primeiro).
 */
export async function listOpenDiagnoses(
  auth: AuthContext,
  opts: { clientId?: string; limit?: number } = {},
): Promise<OpenDiagnosis[]> {
  assertCan(auth.role, "ads.view");
  return withTx(userCtx(auth.userId), async (tx) => {
    const rows = await many<DiagnosisRow & { client_name: string; campaign_name: string }>(
      tx,
      `SELECT x.*, c.name AS client_name, e.name AS campaign_name
       FROM (SELECT DISTINCT ON (d.entity_id) d.id, d.client_id, d.entity_id, d.date::text AS date, d.verdict, d.basis, d.summary, d.signals, d.numbers,
               d.action, d.recommendation, d.status, NULL::text AS acted_by_name, d.acted_at, d.ai
             FROM ad_diagnoses d WHERE d.organization_id = $1 AND ($2::uuid IS NULL OR d.client_id = $2) AND d.date > current_date - 5
             ORDER BY d.entity_id, d.date DESC) x
       JOIN clients c ON c.id = x.client_id AND c.status <> 'archived' JOIN ad_entities e ON e.id = x.entity_id
       WHERE x.status = 'open' AND x.verdict IN ('ruim', 'atencao')
       ORDER BY x.verdict = 'ruim' DESC, lower(c.name), lower(e.name) LIMIT $3`,
      [auth.organizationId, opts.clientId ?? null, Math.min(opts.limit ?? 50, 200)],
    );
    return rows.map((r) => ({ ...map(r), clientName: r.client_name, campaignName: r.campaign_name }));
  });
}

/** Marca a recomendação como feita ou descartada, ou reabre. Nada muda na Meta. */
export async function setDiagnosisStatus(
  auth: AuthContext,
  diagnosisId: string,
  status: DiagnosisStatus,
): Promise<void> {
  assertCan(auth.role, "ads.manage");
  const next = z.enum(["open", "done", "dismissed"]).parse(status);
  const d = await requireDiagnosis(auth, diagnosisId);
  await withTx(userCtx(auth.userId), async (tx) => {
    await tx.query(
      `UPDATE ad_diagnoses SET status = $2, acted_by = CASE WHEN $2 = 'open' THEN NULL ELSE $3::uuid END,
         acted_at = CASE WHEN $2 = 'open' THEN NULL ELSE now() END WHERE id = $1`,
      [d.id, next, auth.userId],
    );
    await audit(tx, userActor(auth), {
      organizationId: auth.organizationId,
      clientId: d.client_id,
      action: `ads.diagnosis_${next}`,
      entityType: "ad_diagnosis",
      entityId: d.id,
      metadata: { action: d.action, verdict: d.verdict, date: d.date, from: d.status },
    });
  });
}

/**
 * Pede à IA uma explicação do diagnóstico já calculado. A IA só recebe os
 * números do diagnóstico e o contexto do cliente; uma resposta que cite número
 * fora desses dados ou peça mais de 20% de mudança de verba é recusada.
 */
export async function explainDiagnosis(auth: AuthContext, diagnosisId: string): Promise<DiagnosisAi> {
  assertCan(auth.role, "ads.manage");
  if (!(await getProvider(auth.organizationId, "traffic.diagnosis"))) throw new ProviderNotConfiguredError();
  const d = await requireDiagnosis(auth, diagnosisId);
  const entity = await withTx(userCtx(auth.userId), (tx) =>
    maybeOne<{
      name: string;
      objective: string | null;
      result_type: string;
      platform: AdPlatform;
      currency: string;
      ai_attempts: number;
      creatives: Array<{ title: string | null; body: string | null }>;
    }>(
      tx,
      `SELECT e.name, e.objective, e.result_type, a.platform, a.currency, d.ai_attempts,
              coalesce((SELECT jsonb_agg(jsonb_build_object('title', x.creative_title, 'body', x.creative_body)) FROM (
                SELECT DISTINCT ad.creative_title, ad.creative_body FROM ad_entities ad JOIN ad_entities s ON s.id = ad.parent_id
                WHERE s.parent_id = e.id AND ad.level = 'ad' AND ad.effective_status = 'ACTIVE' AND coalesce(ad.creative_title, ad.creative_body) IS NOT NULL
                LIMIT 5) x), '[]'::jsonb) AS creatives
       FROM ad_diagnoses d JOIN ad_entities e ON e.id = d.entity_id JOIN ad_accounts a ON a.id = e.ad_account_id WHERE d.id = $1`,
      [d.id],
    ),
  );
  if (!entity) throw new NotFoundError("Campanha não encontrada.");
  const resultType: ResultType = isResultType(entity.result_type) ? entity.result_type : "link_click";
  const r = await runAiSkill(trafficDiagnosisSkill, {
    auth,
    clientId: d.client_id,
    input: buildTrafficInput({
      campaignName: entity.name,
      objective: `${PLATFORM_INFO[entity.platform].name}, ${entity.objective ? (OBJECTIVE_LABELS[entity.objective] ?? entity.objective) : "não informado"}`,
      resultType,
      currency: entity.currency,
      verdict: VERDICT_LABELS[d.verdict],
      summary: d.summary,
      signals: d.signals,
      numbers: d.numbers,
      recommendation: `${ACTION_LABELS[d.action]}: ${d.recommendation}`,
      creatives: entity.creatives.map((c) => ({ title: c.title ?? "", text: c.body ?? "" })),
    }),
    // Resposta recusada conta uma tentativa: o próximo pedido não reaproveita a mesma resposta ruim.
    idempotencyKey: `ads.diagnosis:${d.id}:${entity.ai_attempts}`,
    summary: { campaign: entity.name, verdict: d.verdict, date: d.date },
  });
  if (!r.output.explanation) {
    await withTx(systemCtx("ads.ai_rejected"), (tx) =>
      tx.query("UPDATE ad_diagnoses SET ai_attempts = ai_attempts + 1 WHERE id = $1", [d.id]),
    );
    throw new IntegrationError(
      "A resposta da IA foi descartada: citou números que não estão nos dados da campanha. O diagnóstico por regras continua valendo; tente de novo se quiser.",
      false,
      { providerCode: "ai_rejected" },
    );
  }
  const ai: DiagnosisAi = { ...r.output, isDemo: r.isDemo, model: r.model, at: new Date().toISOString() };
  await withTx(userCtx(auth.userId), (tx) =>
    // Conta a tentativa também no acerto: "Explicar de novo" pede um texto novo, não o mesmo guardado.
    tx.query("UPDATE ad_diagnoses SET ai = $2, ai_attempts = ai_attempts + 1 WHERE id = $1", [
      d.id,
      JSON.stringify(ai),
    ]),
  );
  return ai;
}

/**
 * Briefing para a tela Criar a partir de um diagnóstico: a ideia da IA
 * (`idea` = posição) ou, sem IA, o que as regras apontaram.
 */
export async function getDiagnosisBriefing(
  auth: AuthContext,
  diagnosisId: string,
  idea: number | null,
): Promise<{ clientId: string; title: string; text: string } | null> {
  assertCan(auth.role, "ads.view");
  const d = await requireDiagnosis(auth, diagnosisId).catch((err) => {
    if (err instanceof NotFoundError) return null;
    throw err;
  });
  if (!d) return null;
  const info = await withTx(userCtx(auth.userId), (tx) =>
    maybeOne<{ name: string; title: string | null; body: string | null }>(
      tx,
      `SELECT e.name, ad.creative_title AS title, ad.creative_body AS body
       FROM ad_entities e
       LEFT JOIN LATERAL (
         SELECT x.creative_title, x.creative_body FROM ad_entities x JOIN ad_entities s ON s.id = x.parent_id
         LEFT JOIN ad_metrics_daily m ON m.entity_id = x.id AND m.date > $2::date - 28
         WHERE s.parent_id = e.id AND x.level = 'ad' AND coalesce(x.creative_title, x.creative_body) IS NOT NULL
         GROUP BY x.id ORDER BY sum(m.spend) DESC NULLS LAST LIMIT 1
       ) ad ON true WHERE e.id = $1`,
      [d.entity_id, d.date],
    ),
  );
  if (!info) return null;
  const chosen = idea === null ? null : (d.ai?.ideas[idea] ?? null);
  const current = [info.title, info.body].filter(Boolean).join("\n");
  // Sem custo nem gasto no texto: o briefing vai para a IA que escreve a peça, e esses números são internos.
  const direction =
    d.action === "trocar_criativo"
      ? d.recommendation
      : "Teste uma abordagem diferente da atual, com a oferta clara na primeira frase e na imagem.";
  const text = [
    `Criativo novo para a campanha "${info.name}".`,
    chosen ? `${chosen.hook}\n\n${chosen.brief}` : direction,
    current ? `Anúncio atual (não repetir a abordagem):\n${current}` : "",
  ].filter(Boolean);
  return { clientId: d.client_id, title: chosen?.title ?? "", text: text.join("\n\n").slice(0, 6000) };
}
