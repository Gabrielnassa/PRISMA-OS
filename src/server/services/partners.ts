import { z } from "zod";
import { many, maybeOne, one, userCtx, withTx, type Queryable } from "../db";
import type { AuthContext } from "../auth/types";
import { assertCan, can } from "../authz/permissions";
import { ConflictError, NotFoundError, ValidationError } from "../errors";
import { addDays, dateInTimeZone } from "@/lib/ads/dates";
import type { PartnerFacts } from "@/lib/consultant/findings";
import { formatPhone, maskEmail, maskPhone, normalizeEmail, normalizePhone } from "@/lib/leads/contact";
import {
  authorizationState,
  CHANNELS,
  EXPIRING_DAYS,
  PARTNER_KINDS,
  PARTNER_STAGES,
  type AuthorizationState,
  type Channel,
  type PartnerKind,
  type PartnerStage,
} from "@/lib/partners";
import { audit, userActor } from "./audit";
import { requireClient } from "./clients";

/**
 * Parcerias de cada cliente: criadores UGC, influenciadores e imprensa, com as
 * autorizações de uso e o que foi entregue. Como nos leads, são dados pessoais:
 * a auditoria guarda só ids e nomes de campos, e o papel de leitura vê o
 * contato mascarado.
 */

const TIME_ZONE = "America/Sao_Paulo";
const isId = (id: string) => z.string().uuid().safeParse(id).success;

export interface PartnerListItem {
  id: string;
  clientId: string;
  clientName: string;
  kind: PartnerKind;
  name: string;
  handle: string;
  audience: number | null;
  stage: PartnerStage;
  fee: number | null;
  nextStep: string;
  nextStepOn: string | null;
  /** O próximo passo passou da data e a parceria segue em aberto. */
  overdue: boolean;
  deliveries: number;
  /** A autorização que mais pede atenção; nulo quando não há nenhuma. */
  authorization: { state: AuthorizationState; endsOn: string | null } | null;
}

export interface PartnerAuthorization {
  id: string;
  subject: string;
  channels: Channel[];
  startsOn: string;
  endsOn: string | null;
  state: AuthorizationState;
  proof: { mediaId: string; filename: string; removed: boolean } | null;
  proofNote: string;
}

export interface PartnerDetail extends PartnerListItem {
  profileUrl: string;
  topic: string;
  email: string | null;
  phone: string | null;
  contactMasked: boolean;
  notes: string;
  authorizations: PartnerAuthorization[];
  delivered: Array<{ id: string; title: string; url: string; deliveredOn: string }>;
  today: string;
}

type Row = {
  id: string;
  client_id: string;
  client_name: string;
  kind: PartnerKind;
  name: string;
  handle: string;
  audience: string | null;
  stage: PartnerStage;
  fee: string | null;
  next_step: string;
  next_step_on: string | null;
  deliveries: number;
  authorizations: Array<{ starts_on: string; ends_on: string | null; closed_reason: "retirado" | "revogada" | null }>;
};

const COLUMNS = `p.id, p.client_id, c.name AS client_name, p.kind, p.name, p.handle, p.audience, p.stage, p.fee, p.next_step, p.next_step_on::text AS next_step_on,
  (SELECT count(*)::int FROM partner_deliveries d WHERE d.partner_id = p.id) AS deliveries,
  (SELECT coalesce(jsonb_agg(jsonb_build_object('starts_on', a.starts_on, 'ends_on', a.ends_on, 'closed_reason', a.closed_reason)), '[]'::jsonb)
   FROM partner_authorizations a WHERE a.partner_id = p.id) AS authorizations`;
const FROM = "FROM partners p JOIN clients c ON c.id = p.client_id";

const URGENCY: AuthorizationState[] = ["vencida", "vencendo", "vigente", "futura", "revogada", "retirado"];

function toItem(r: Row, today: string): PartnerListItem {
  const states = r.authorizations
    .map((a) => ({
      state: authorizationState({ startsOn: a.starts_on, endsOn: a.ends_on, closedReason: a.closed_reason }, today),
      endsOn: a.ends_on,
    }))
    .sort((a, b) => URGENCY.indexOf(a.state) - URGENCY.indexOf(b.state));
  return {
    id: r.id,
    clientId: r.client_id,
    clientName: r.client_name,
    kind: r.kind,
    name: r.name,
    handle: r.handle,
    audience: r.audience === null ? null : Number(r.audience),
    stage: r.stage,
    fee: r.fee === null ? null : Number(r.fee),
    nextStep: r.next_step,
    nextStepOn: r.next_step_on,
    overdue: isOverdue(r.stage, r.next_step_on, today),
    deliveries: r.deliveries,
    authorization: states[0] ?? null,
  };
}

const isOverdue = (stage: PartnerStage, on: string | null, today: string) =>
  on !== null && on < today && stage !== "entregue" && stage !== "recusado";

export interface PartnerFilters {
  clientId?: string;
  kind?: PartnerKind;
  stage?: PartnerStage;
  search?: string;
  page?: number;
}
export const PARTNERS_PAGE = 50;

export async function listPartners(
  auth: AuthContext,
  f: PartnerFilters = {},
  now = new Date(),
): Promise<{ items: PartnerListItem[]; total: number; pageSize: number }> {
  assertCan(auth.role, "partners.view");
  const today = dateInTimeZone(now, TIME_ZONE);
  const search = f.search?.trim() ? `%${f.search.trim().replace(/[\\%_]/g, (c) => `\\${c}`)}%` : null;
  const where = `WHERE p.organization_id = $1 AND ($2::uuid IS NULL OR p.client_id = $2) AND ($2::uuid IS NOT NULL OR c.status <> 'archived')
    AND ($3::text IS NULL OR p.kind = $3) AND ($4::text IS NULL OR p.stage = $4)
    AND ($5::text IS NULL OR app_plain(p.name) LIKE app_plain($5) OR p.handle ILIKE $5 OR app_plain(p.topic) LIKE app_plain($5))`;
  const params = [auth.organizationId, f.clientId ?? null, f.kind ?? null, f.stage ?? null, search];
  return withTx(userCtx(auth.userId), async (tx) => {
    const { n } = await one<{ n: number }>(tx, `SELECT count(*)::int AS n ${FROM} ${where}`, params);
    const rows = await many<Row>(
      tx,
      `SELECT ${COLUMNS} ${FROM} ${where}
       ORDER BY (p.stage IN ('entregue', 'recusado')), p.next_step_on NULLS LAST, lower(p.name), p.id LIMIT ${PARTNERS_PAGE} OFFSET $6`,
      [...params, (Math.max(1, Math.floor(f.page ?? 1)) - 1) * PARTNERS_PAGE],
    );
    return { items: rows.map((r) => toItem(r, today)), total: n, pageSize: PARTNERS_PAGE };
  });
}

export async function getPartner(auth: AuthContext, partnerId: string, now = new Date()): Promise<PartnerDetail> {
  assertCan(auth.role, "partners.view");
  if (!isId(partnerId)) throw new NotFoundError("Parceria não encontrada.");
  const today = dateInTimeZone(now, TIME_ZONE);
  const masked = !can(auth.role, "leads.contact");
  return withTx(userCtx(auth.userId), async (tx) => {
    const r = await maybeOne<
      Row & { profile_url: string; topic: string; email: string | null; phone: string | null; notes: string }
    >(
      tx,
      `SELECT ${COLUMNS}, p.profile_url, p.topic, p.email, p.phone, p.notes ${FROM} WHERE p.id = $1 AND p.organization_id = $2`,
      [partnerId, auth.organizationId],
    );
    if (!r) throw new NotFoundError("Parceria não encontrada.");
    const authorizations = await many<{
      id: string;
      subject: string;
      channels: Channel[];
      starts_on: string;
      ends_on: string | null;
      closed_reason: "retirado" | "revogada" | null;
      proof_media_id: string | null;
      filename: string | null;
      removed: boolean;
      proof_note: string;
    }>(
      tx,
      `SELECT a.id, a.subject, a.channels, a.starts_on::text AS starts_on, a.ends_on::text AS ends_on, a.closed_reason, a.proof_media_id,
              m.filename, m.deleted_at IS NOT NULL AS removed, a.proof_note
       FROM partner_authorizations a LEFT JOIN media_assets m ON m.id = a.proof_media_id
       WHERE a.partner_id = $1 ORDER BY (a.closed_at IS NOT NULL), a.ends_on NULLS LAST, a.created_at`,
      [partnerId],
    );
    const delivered = await many<{ id: string; title: string; url: string; delivered_on: string }>(
      tx,
      `SELECT id, title, url, delivered_on::text AS delivered_on FROM partner_deliveries
       WHERE partner_id = $1 ORDER BY delivered_on DESC, created_at DESC`,
      [partnerId],
    );
    return {
      ...toItem(r, today),
      profileUrl: r.profile_url,
      topic: r.topic,
      email: masked ? maskEmail(r.email) : r.email,
      phone: masked ? maskPhone(r.phone) : formatPhone(r.phone) || null,
      contactMasked: masked,
      notes: masked ? "" : r.notes,
      today,
      authorizations: authorizations.map((a) => ({
        id: a.id,
        subject: a.subject,
        channels: a.channels,
        startsOn: a.starts_on,
        endsOn: a.ends_on,
        state: authorizationState({ startsOn: a.starts_on, endsOn: a.ends_on, closedReason: a.closed_reason }, today),
        proof: a.proof_media_id ? { mediaId: a.proof_media_id, filename: a.filename ?? "", removed: a.removed } : null,
        proofNote: a.proof_note,
      })),
      delivered: delivered.map((d) => ({ id: d.id, title: d.title, url: d.url, deliveredOn: d.delivered_on })),
    };
  });
}

// ---------------------------------------------------------------------------
// Cadastro e edição
// ---------------------------------------------------------------------------

const text = (max: number) => z.string().trim().max(max, `No máximo ${max} caracteres.`).default("");
const contact = (normalize: (v: string) => string | null, message: string) =>
  z
    .string()
    .trim()
    .default("")
    .transform((v, ctx): string | null => {
      if (!v) return null;
      const r = normalize(v);
      if (r === null) ctx.addIssue({ code: "custom", message });
      return r;
    });
const webUrl = (max: number) =>
  z
    .string()
    .trim()
    .max(max, "Endereço longo demais.")
    .default("")
    .refine((v) => !v || (/^https?:\/\//i.test(v) && URL.canParse(v)), "Use o endereço completo, com https://.");
/** 30/02 não existe, mas `Date.parse` aceita e vira 02/03. */
const isCalendarDate = (v: string) =>
  /^(19|20|21)\d{2}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v)) && new Date(v).toISOString().startsWith(v);
const date = (message: string) =>
  z
    .string()
    .trim()
    .refine((v) => isCalendarDate(v), message);
const optionalDate = z.union([z.literal("").transform(() => null), z.null(), date("Data inválida.")]).default(null);

const PartnerSchema = z.object({
  kind: z.enum(PARTNER_KINDS, "Escolha o tipo."),
  name: z.string().trim().min(1, "Informe o nome.").max(200),
  handle: text(200),
  profileUrl: webUrl(500),
  audience: z
    .number("Número inválido.")
    .int("Use um número inteiro.")
    .min(0)
    .max(10_000_000_000)
    .nullable()
    .default(null),
  topic: text(200),
  email: contact(normalizeEmail, "E-mail inválido."),
  phone: contact(normalizePhone, "Telefone inválido. Use DDD e número."),
  fee: z.number("Valor inválido.").min(0, "O valor não pode ser negativo.").max(999_999_999).nullable().default(null),
  nextStep: text(300),
  nextStepOn: optionalDate,
  notes: text(4000),
});
export type PartnerInput = z.input<typeof PartnerSchema>;

function parse<S extends z.ZodType>(schema: S, raw: unknown): z.output<S> {
  const p = schema.safeParse(raw);
  if (p.success) return p.data;
  const fieldErrors: Record<string, string> = {};
  for (const i of p.error.issues) fieldErrors[String(i.path[0])] ??= i.message;
  throw new ValidationError(p.error.issues[0]!.message, fieldErrors);
}

const values = (p: z.output<typeof PartnerSchema>) => [
  p.kind,
  p.name,
  p.handle,
  p.profileUrl,
  p.audience,
  p.topic,
  p.email,
  p.phone,
  p.fee,
  p.nextStep,
  p.nextStepOn,
  p.notes,
];

export async function createPartner(auth: AuthContext, clientId: string, raw: PartnerInput): Promise<{ id: string }> {
  assertCan(auth.role, "partners.manage");
  const p = parse(PartnerSchema, raw);
  return withTx(userCtx(auth.userId), async (tx) => {
    const client = await requireClient(tx, auth, clientId);
    if (client.status === "archived") throw new ConflictError("Cliente arquivado.");
    const row = await one<{ id: string }>(
      tx,
      `INSERT INTO partners (organization_id, client_id, created_by, kind, name, handle, profile_url, audience, topic, email, phone, fee, next_step, next_step_on, notes)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15) RETURNING id`,
      [auth.organizationId, clientId, auth.userId, ...values(p)],
    );
    await log(tx, auth, clientId, "partner.created", row.id, { kind: p.kind });
    return row;
  });
}

const log = (
  tx: Queryable,
  auth: AuthContext,
  clientId: string,
  action: string,
  partnerId: string,
  metadata: Record<string, unknown> = {},
) =>
  audit(tx, userActor(auth), {
    organizationId: auth.organizationId,
    clientId,
    action,
    entityType: "partner",
    entityId: partnerId,
    metadata,
  });

/** Trava a parceria e devolve o cliente dela. */
async function lock(tx: Queryable, auth: AuthContext, partnerId: string) {
  const row = isId(partnerId)
    ? await maybeOne<{ client_id: string; stage: PartnerStage }>(
        tx,
        "SELECT client_id, stage FROM partners WHERE id = $1 AND organization_id = $2 FOR UPDATE",
        [partnerId, auth.organizationId],
      )
    : null;
  if (!row) throw new NotFoundError("Parceria não encontrada.");
  return { clientId: row.client_id, stage: row.stage };
}

export async function updatePartner(auth: AuthContext, partnerId: string, raw: PartnerInput): Promise<void> {
  assertCan(auth.role, "partners.manage");
  const p = parse(PartnerSchema, raw);
  await withTx(userCtx(auth.userId), async (tx) => {
    const { clientId } = await lock(tx, auth, partnerId);
    await tx.query(
      `UPDATE partners SET kind = $2, name = $3, handle = $4, profile_url = $5, audience = $6, topic = $7, email = $8, phone = $9, fee = $10,
         next_step = $11, next_step_on = $12, notes = $13 WHERE id = $1`,
      [partnerId, ...values(p)],
    );
    await log(tx, auth, clientId, "partner.updated", partnerId);
  });
}

export async function movePartner(auth: AuthContext, partnerId: string, stage: PartnerStage): Promise<void> {
  assertCan(auth.role, "partners.manage");
  if (!PARTNER_STAGES.includes(stage)) throw new ValidationError("Etapa desconhecida.");
  await withTx(userCtx(auth.userId), async (tx) => {
    const p = await lock(tx, auth, partnerId);
    if (p.stage === stage) return;
    await tx.query("UPDATE partners SET stage = $2, stage_changed_at = now() WHERE id = $1", [partnerId, stage]);
    await log(tx, auth, p.clientId, "partner.moved", partnerId, { from: p.stage, to: stage });
  });
}

/** Apaga a pessoa, as autorizações e as entregas. O documento de prova continua na Mídia. */
export async function deletePartner(auth: AuthContext, partnerId: string): Promise<void> {
  assertCan(auth.role, "partners.delete");
  await withTx(userCtx(auth.userId), async (tx) => {
    const { clientId } = await lock(tx, auth, partnerId);
    await tx.query("DELETE FROM partners WHERE id = $1", [partnerId]);
    await log(tx, auth, clientId, "partner.deleted", partnerId);
  });
}

// ---------------------------------------------------------------------------
// Autorizações de uso e entregas
// ---------------------------------------------------------------------------

const AuthorizationSchema = z
  .object({
    subject: z.string().trim().min(1, "Diga o que pode ser usado.").max(500),
    channels: z.array(z.enum(CHANNELS)).min(1, "Marque onde pode ser usado."),
    startsOn: date("Informe quando começa."),
    endsOn: optionalDate,
    proofMediaId: z.union([z.literal("").transform(() => null), z.null(), z.string().uuid()]).default(null),
    proofNote: text(500),
  })
  .refine((a) => !a.endsOn || a.endsOn >= a.startsOn, {
    path: ["endsOn"],
    message: "O fim precisa ser depois do começo.",
  })
  .refine((a) => a.proofMediaId || a.proofNote, {
    path: ["proofNote"],
    message: "Escolha o documento ou diga onde a prova está guardada.",
  });
export type AuthorizationInput = z.input<typeof AuthorizationSchema>;

export async function addAuthorization(auth: AuthContext, partnerId: string, raw: AuthorizationInput): Promise<void> {
  assertCan(auth.role, "partners.manage");
  const a = parse(AuthorizationSchema, raw);
  await withTx(userCtx(auth.userId), async (tx) => {
    const { clientId } = await lock(tx, auth, partnerId);
    if (
      a.proofMediaId &&
      !(await maybeOne(tx, "SELECT 1 FROM media_assets WHERE id = $1 AND client_id = $2 AND deleted_at IS NULL", [
        a.proofMediaId,
        clientId,
      ]))
    )
      throw new ValidationError("Este documento não está mais na Mídia do cliente.", {
        proofMediaId: "Escolha outro.",
      });
    const row = await one<{ id: string }>(
      tx,
      `INSERT INTO partner_authorizations (organization_id, client_id, partner_id, subject, channels, starts_on, ends_on, proof_media_id, proof_note, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id`,
      [
        auth.organizationId,
        clientId,
        partnerId,
        a.subject,
        [...new Set(a.channels)],
        a.startsOn,
        a.endsOn,
        a.proofMediaId,
        a.proofNote,
        auth.userId,
      ],
    );
    await log(tx, auth, clientId, "partner.authorization_added", partnerId, {
      authorizationId: row.id,
      channels: a.channels,
      endsOn: a.endsOn,
    });
  });
}

/** Encerra: o conteúdo já saiu do ar, ou a pessoa retirou a autorização. Fica registrado, não some. */
export async function closeAuthorization(
  auth: AuthContext,
  authorizationId: string,
  reason: "retirado" | "revogada",
): Promise<void> {
  assertCan(auth.role, "partners.manage");
  if (!isId(authorizationId) || !["retirado", "revogada"].includes(reason))
    throw new NotFoundError("Autorização não encontrada.");
  await withTx(userCtx(auth.userId), async (tx) => {
    const row = await maybeOne<{ partner_id: string; client_id: string }>(
      tx,
      `UPDATE partner_authorizations SET closed_at = now(), closed_reason = $3
       WHERE id = $1 AND organization_id = $2 AND closed_at IS NULL RETURNING partner_id, client_id`,
      [authorizationId, auth.organizationId, reason],
    );
    if (!row) throw new ConflictError("Esta autorização já foi encerrada.");
    await log(tx, auth, row.client_id, "partner.authorization_closed", row.partner_id, { authorizationId, reason });
  });
}

const DeliverySchema = z.object({
  title: z.string().trim().min(1, "Diga o que foi entregue.").max(300),
  url: webUrl(1000),
  deliveredOn: date("Informe a data."),
});

export async function addDelivery(
  auth: AuthContext,
  partnerId: string,
  raw: z.input<typeof DeliverySchema>,
): Promise<void> {
  assertCan(auth.role, "partners.manage");
  const d = parse(DeliverySchema, raw);
  await withTx(userCtx(auth.userId), async (tx) => {
    const { clientId } = await lock(tx, auth, partnerId);
    await tx.query(
      `INSERT INTO partner_deliveries (organization_id, client_id, partner_id, title, url, delivered_on, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [auth.organizationId, clientId, partnerId, d.title, d.url, d.deliveredOn, auth.userId],
    );
    await log(tx, auth, clientId, "partner.delivery_added", partnerId);
  });
}

export async function removeDelivery(auth: AuthContext, deliveryId: string): Promise<void> {
  assertCan(auth.role, "partners.manage");
  await withTx(userCtx(auth.userId), async (tx) => {
    const row = isId(deliveryId)
      ? await maybeOne<{ partner_id: string; client_id: string }>(
          tx,
          "DELETE FROM partner_deliveries WHERE id = $1 AND organization_id = $2 RETURNING partner_id, client_id",
          [deliveryId, auth.organizationId],
        )
      : null;
    if (!row) throw new NotFoundError("Entrega não encontrada.");
    await log(tx, auth, row.client_id, "partner.delivery_removed", row.partner_id);
  });
}

// ---------------------------------------------------------------------------
// Para o Consultor
// ---------------------------------------------------------------------------

/** O que pede atenção nas parcerias, por cliente. Clientes sem parceria ficam de fora. */
export async function partnerFacts(
  tx: Queryable,
  clientIds: string[],
  today: string,
): Promise<Map<string, PartnerFacts>> {
  const rows = await many<{
    id: string;
    client_id: string;
    kind: PartnerKind;
    name: string;
    stage: PartnerStage;
    next_step_on: string | null;
  }>(
    tx,
    "SELECT id, client_id, kind, name, stage, next_step_on::text AS next_step_on FROM partners WHERE client_id = ANY($1) ORDER BY next_step_on NULLS LAST, name",
    [clientIds],
  );
  const open = await many<{ partner_id: string; starts_on: string; ends_on: string | null; ads: boolean }>(
    tx,
    `SELECT partner_id, starts_on::text AS starts_on, ends_on::text AS ends_on, 'anuncios' = ANY (channels) AS ads FROM partner_authorizations
     WHERE client_id = ANY($1) AND closed_at IS NULL ORDER BY ends_on NULLS LAST`,
    [clientIds],
  );
  const limit = addDays(today, EXPIRING_DAYS);
  const out = new Map<string, PartnerFacts>();
  for (const p of rows) {
    const f = out.get(p.client_id) ?? { open: 0, expired: [], expiring: [], unauthorized: [], overdue: [] };
    out.set(p.client_id, f);
    const who = { partnerId: p.id, name: p.name };
    const mine = open.filter((a) => a.partner_id === p.id);
    if (p.stage !== "recusado" && p.stage !== "entregue") f.open++;
    for (const a of mine) {
      if (!a.ends_on) continue;
      if (a.ends_on < today) f.expired.push({ ...who, endsOn: a.ends_on, ads: a.ads });
      else if (a.ends_on <= limit) f.expiring.push({ ...who, endsOn: a.ends_on });
    }
    // Imprensa publica no próprio veículo; e a vencida já aparece com o motivo dela.
    if (p.kind !== "press" && (p.stage === "fechado" || p.stage === "entregue") && !mine.length)
      f.unauthorized.push(who);
    if (isOverdue(p.stage, p.next_step_on, today)) f.overdue.push(who);
  }
  return out;
}
