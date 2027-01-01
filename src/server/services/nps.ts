import { z } from "zod";
import { many, maybeOne, one, systemCtx, userCtx, withTx } from "../db";
import type { AuthContext } from "../auth/types";
import { assertCan } from "../authz/permissions";
import { ConflictError, NotFoundError, ValidationError } from "../errors";
import { randomToken, sha256 } from "../crypto/secrets";
import { computeMetric, type MetricResult } from "@/lib/metrics";
import { audit, userActor } from "./audit";
import { requireClient } from "./clients";
import { publicBase } from "./integration-apps";
import { notifyNpsAnswer } from "./notifications";
import { hitRateLimit } from "./rate-limit";

/**
 * Pesquisa de NPS por link público, sem login:
 * - `single`: para uma pessoa, aceita uma resposta;
 * - `collective`: anônimo, para mandar a muita gente. Uma resposta por
 *   navegador, com limite por hora no link e por endereço de rede. Contém
 *   abuso casual; não identifica nem garante uma resposta por pessoa.
 * O link aparece uma vez: no banco fica só o hash do token.
 */

export type NpsKind = "single" | "collective";
export const NPS_KIND_LABELS: Record<NpsKind, string> = {
  single: "Uma resposta",
  collective: "Coletivo anônimo",
};

export const NPS_LIMITS = { perSurveyPerHour: 300, perIpPerHour: 20 } as const;

const CreateSchema = z.object({
  clientId: z.string().uuid("Escolha o cliente."),
  title: z.string().trim().min(2, "Dê um nome à pesquisa.").max(120),
  kind: z.enum(["single", "collective"], "Escolha o tipo do link."),
  days: z.number().int().min(1, "De 1 a 180 dias.").max(180, "De 1 a 180 dias.").default(30),
});

export async function createNpsSurvey(
  auth: AuthContext,
  raw: z.input<typeof CreateSchema>,
): Promise<{ id: string; url: string; expiresAt: string }> {
  assertCan(auth.role, "results.manage");
  const p = CreateSchema.safeParse(raw);
  if (!p.success)
    throw new ValidationError(p.error.issues[0]!.message, {
      [String(p.error.issues[0]!.path[0])]: p.error.issues[0]!.message,
    });
  const base = publicBase().url;
  if (!base) throw new ValidationError("Defina APP_URL (o endereço do sistema) para gerar links.");
  const d = p.data;
  const token = randomToken(24);
  return withTx(userCtx(auth.userId), async (tx) => {
    await requireClient(tx, auth, d.clientId);
    const r = await one<{ id: string; expires_at: Date }>(
      tx,
      `INSERT INTO nps_surveys (organization_id, client_id, title, kind, token_hash, expires_at, created_by)
       VALUES ($1, $2, $3, $4, $5, now() + make_interval(days => $6), $7) RETURNING id, expires_at`,
      [auth.organizationId, d.clientId, d.title, d.kind, sha256(token), d.days, auth.userId],
    );
    await audit(tx, userActor(auth), {
      organizationId: auth.organizationId,
      clientId: d.clientId,
      action: "nps.survey_created",
      entityType: "nps_survey",
      entityId: r.id,
      metadata: { kind: d.kind },
    });
    return { id: r.id, url: `${base}/nps/${token}`, expiresAt: r.expires_at.toISOString() };
  });
}

export interface NpsScore {
  promoters: number;
  passives: number;
  detractors: number;
  responses: number;
  nps: MetricResult;
}

const COUNTS = `count(r.id) FILTER (WHERE r.score >= 9)::int AS promoters, count(r.id) FILTER (WHERE r.score BETWEEN 7 AND 8)::int AS passives,
  count(r.id) FILTER (WHERE r.score <= 6)::int AS detractors`;
type Counts = { promoters: number; passives: number; detractors: number };
const score = ({ promoters, passives, detractors }: Counts): NpsScore => ({
  promoters,
  passives,
  detractors,
  responses: promoters + passives + detractors,
  nps: computeMetric("nps", { promoters, passives, detractors }),
});

export interface NpsSurvey extends NpsScore {
  id: string;
  clientId: string;
  clientName: string;
  title: string;
  kind: NpsKind;
  open: boolean;
  expiresAt: string;
  createdAt: string;
}

export async function listNpsSurveys(auth: AuthContext, clientId?: string): Promise<NpsSurvey[]> {
  assertCan(auth.role, "results.view");
  return withTx(userCtx(auth.userId), async (tx) => {
    if (clientId) await requireClient(tx, auth, clientId);
    const rows = await many<
      Counts & {
        id: string;
        client_id: string;
        client_name: string;
        title: string;
        kind: NpsKind;
        open: boolean;
        expires_at: Date;
        created_at: Date;
      }
    >(
      tx,
      `SELECT s.id, s.client_id, c.name AS client_name, s.title, s.kind, (s.closed_at IS NULL AND s.expires_at > now()) AS open, s.expires_at, s.created_at, ${COUNTS}
       FROM nps_surveys s JOIN clients c ON c.id = s.client_id LEFT JOIN nps_responses r ON r.survey_id = s.id
       WHERE s.organization_id = $1 AND ($2::uuid IS NULL OR s.client_id = $2) AND ($2::uuid IS NOT NULL OR c.status <> 'archived')
       GROUP BY s.id, c.name ORDER BY s.created_at DESC LIMIT 200`,
      [auth.organizationId, clientId ?? null],
    );
    return rows.map((r) => ({
      id: r.id,
      clientId: r.client_id,
      clientName: r.client_name,
      title: r.title,
      kind: r.kind,
      open: r.open,
      expiresAt: r.expires_at.toISOString(),
      createdAt: r.created_at.toISOString(),
      ...score(r),
    }));
  });
}

export interface NpsResults extends NpsScore {
  /** Respostas mais recentes (até 100), com o comentário quando houver. */
  answers: Array<{
    id: string;
    clientName: string;
    surveyTitle: string;
    score: number;
    comment: string;
    createdAt: string;
  }>;
}

/** Promotores, neutros, detratores e comentários de um cliente ou de todos os que a pessoa acessa. */
export async function getNpsResults(
  auth: AuthContext,
  f: { clientId?: string; surveyId?: string } = {},
): Promise<NpsResults> {
  assertCan(auth.role, "results.view");
  for (const id of [f.clientId, f.surveyId])
    if (id && !z.string().uuid().safeParse(id).success) throw new NotFoundError("Pesquisa não encontrada.");
  const params = [auth.organizationId, f.clientId ?? null, f.surveyId ?? null];
  const where = `r.organization_id = $1 AND ($2::uuid IS NULL OR r.client_id = $2) AND ($3::uuid IS NULL OR r.survey_id = $3)
    AND ($2::uuid IS NOT NULL OR c.status <> 'archived')`;
  return withTx(userCtx(auth.userId), async (tx) => {
    const counts = await one<Counts>(
      tx,
      `SELECT ${COUNTS} FROM nps_responses r JOIN clients c ON c.id = r.client_id WHERE ${where}`,
      params,
    );
    const rows = await many<{
      id: string;
      client_name: string;
      title: string;
      score: number;
      comment: string;
      created_at: Date;
    }>(
      tx,
      `SELECT r.id, c.name AS client_name, s.title, r.score, r.comment, r.created_at
       FROM nps_responses r JOIN clients c ON c.id = r.client_id JOIN nps_surveys s ON s.id = r.survey_id
       WHERE ${where} ORDER BY r.created_at DESC, r.id LIMIT 100`,
      params,
    );
    return {
      ...score(counts),
      answers: rows.map((r) => ({
        id: r.id,
        clientName: r.client_name,
        surveyTitle: r.title,
        score: r.score,
        comment: r.comment,
        createdAt: r.created_at.toISOString(),
      })),
    };
  });
}

/** Encerra o link; as respostas continuam. */
export async function closeNpsSurvey(auth: AuthContext, surveyId: string): Promise<void> {
  assertCan(auth.role, "results.manage");
  if (!z.string().uuid().safeParse(surveyId).success) throw new NotFoundError("Pesquisa não encontrada.");
  await withTx(userCtx(auth.userId), async (tx) => {
    const r = await maybeOne<{ client_id: string }>(
      tx,
      "UPDATE nps_surveys SET closed_at = coalesce(closed_at, now()) WHERE id = $1 AND organization_id = $2 RETURNING client_id",
      [surveyId, auth.organizationId],
    );
    if (!r) throw new NotFoundError("Pesquisa não encontrada.");
    await audit(tx, userActor(auth), {
      organizationId: auth.organizationId,
      clientId: r.client_id,
      action: "nps.survey_closed",
      entityType: "nps_survey",
      entityId: surveyId,
    });
  });
}

/** Apaga uma resposta (ex.: comentário com dado pessoal). */
export async function deleteNpsResponse(auth: AuthContext, responseId: string): Promise<void> {
  assertCan(auth.role, "leads.delete");
  if (!z.string().uuid().safeParse(responseId).success) throw new NotFoundError("Resposta não encontrada.");
  await withTx(userCtx(auth.userId), async (tx) => {
    const r = await maybeOne<{ client_id: string }>(
      tx,
      "DELETE FROM nps_responses WHERE id = $1 AND organization_id = $2 RETURNING client_id",
      [responseId, auth.organizationId],
    );
    if (!r) throw new NotFoundError("Resposta não encontrada.");
    await audit(tx, userActor(auth), {
      organizationId: auth.organizationId,
      clientId: r.client_id,
      action: "nps.response_deleted",
      entityType: "nps_response",
      entityId: responseId,
    });
  });
}

// ---------------------------------------------------------------------------
// Página pública
// ---------------------------------------------------------------------------

type PublicRow = {
  id: string;
  organization_id: string;
  client_id: string;
  kind: NpsKind;
  open: boolean;
  client_name: string;
  answered: boolean;
};

const respondentOf = (s: Pick<PublicRow, "id" | "kind">, visitorId: string | null) =>
  s.kind === "single" ? "single" : visitorId ? sha256(`${s.id}:${visitorId}`) : "";

async function loadSurvey(token: string, visitorId: string | null): Promise<PublicRow | null> {
  if (!/^[A-Za-z0-9_-]{32}$/.test(token)) return null;
  return withTx(systemCtx("nps.read"), async (tx) => {
    const s = await maybeOne<Omit<PublicRow, "answered">>(
      tx,
      `SELECT s.id, s.organization_id, s.client_id, s.kind, (s.closed_at IS NULL AND s.expires_at > now()) AS open, c.name AS client_name
       FROM nps_surveys s JOIN clients c ON c.id = s.client_id WHERE s.token_hash = $1 AND c.status <> 'archived'`,
      [sha256(token)],
    );
    if (!s) return null;
    const answered = await maybeOne(tx, "SELECT 1 FROM nps_responses WHERE survey_id = $1 AND respondent = $2", [
      s.id,
      respondentOf(s, visitorId),
    ]);
    return { ...s, answered: answered !== null };
  });
}

/** Dados da página pública. `null` quando o link não existe, venceu ou foi encerrado. */
export async function getPublicNps(
  token: string,
  visitorId: string | null,
): Promise<{ clientName: string; kind: NpsKind; answered: boolean } | null> {
  const s = await loadSurvey(token, visitorId);
  // Quem já respondeu continua vendo o agradecimento, mesmo com o link encerrado.
  if (!s || (!s.open && !s.answered)) return null;
  return { clientName: s.client_name, kind: s.kind, answered: s.answered };
}

const AnswerSchema = z.object({
  score: z.number("Escolha uma nota de 0 a 10.").int("Escolha uma nota de 0 a 10.").min(0).max(10),
  comment: z.string().trim().max(2000, "No máximo 2.000 caracteres.").default(""),
});

export async function answerNps(
  token: string,
  raw: { score: number | null; comment?: string },
  visitor: { id: string; ip: string | null },
): Promise<void> {
  const s = await loadSurvey(token, visitor.id);
  if (!s || (!s.open && !s.answered)) throw new NotFoundError("Este link não vale mais.");
  if (s.answered) throw new ConflictError("Esta pesquisa já foi respondida.");
  await hitRateLimit(`nps:${s.id}`, NPS_LIMITS.perSurveyPerHour, 3600);
  if (visitor.ip)
    await hitRateLimit(`nps:${s.id}:ip:${sha256(`${token}:${visitor.ip}`)}`, NPS_LIMITS.perIpPerHour, 3600);
  const p = AnswerSchema.safeParse(raw);
  if (!p.success)
    throw new ValidationError(p.error.issues[0]!.message, {
      [String(p.error.issues[0]!.path[0])]: p.error.issues[0]!.message,
    });
  const saved = await withTx(systemCtx("nps.answer"), (tx) =>
    tx.query(
      `INSERT INTO nps_responses (organization_id, client_id, survey_id, score, comment, respondent)
       VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (survey_id, respondent) DO NOTHING`,
      [s.organization_id, s.client_id, s.id, p.data.score, p.data.comment, respondentOf(s, visitor.id)],
    ),
  );
  if (saved.rowCount === 0) throw new ConflictError("Esta pesquisa já foi respondida.");
  await notifyNpsAnswer({
    organizationId: s.organization_id,
    clientId: s.client_id,
    score: p.data.score,
    comment: p.data.comment,
  });
}
