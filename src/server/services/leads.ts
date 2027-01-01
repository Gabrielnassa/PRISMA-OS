import { z } from "zod";
import { many, maybeOne, one, pgErrorCode, systemCtx, userCtx, withTx, type Queryable, type Tx } from "../db";
import type { AuthContext } from "../auth/types";
import { assertCan, can } from "../authz/permissions";
import { env } from "../env";
import { ConflictError, NotFoundError, ValidationError } from "../errors";
import { formatPhone, maskEmail, maskPhone, normalizeEmail, normalizePhone } from "@/lib/leads/contact";
import { LEAD_SOURCES, PAID_SOURCES, type LeadSource } from "@/lib/leads/sources";
import { LEAD_STAGES, stageTimes, type LeadStage } from "@/lib/leads/stages";
import type { Sort } from "@/lib/sort";
import { computeMetric, type MetricResult } from "@/lib/metrics";
import { audit, userActor } from "./audit";
import { requireClient } from "./clients";
import { notifyLeadsAssigned } from "./notifications";
import { emitEvent } from "./webhooks";

/**
 * Leads (CRM) de cada cliente: cadastro, etapas do funil, histórico e
 * privacidade. São dados pessoais:
 * - quem tem o papel de leitura vê o contato mascarado e não busca por ele;
 * - auditoria, histórico, logs e webhooks guardam só ids, etapas e nomes de campos;
 * - excluir e anonimizar são da administração.
 */

export type LeadEntry = "manual" | "import" | "form";

export interface LeadListItem {
  id: string;
  clientId: string;
  clientName: string;
  name: string;
  email: string | null;
  phone: string | null;
  source: LeadSource;
  campaign: string;
  stage: LeadStage;
  value: number | null;
  ownerName: string | null;
  receivedAt: string;
  stageChangedAt: string;
  anonymized: boolean;
}

export interface LeadEvent {
  id: string;
  kind: "created" | "stage" | "updated" | "resubmitted" | "anonymized";
  fromStage: LeadStage | null;
  toStage: LeadStage | null;
  fields: string[];
  actorName: string | null;
  createdAt: string;
}

export interface LeadDetail extends LeadListItem {
  entry: LeadEntry;
  utm: { source: string; medium: string; campaign: string; term: string; content: string };
  landingPage: { id: string; name: string } | null;
  ctaText: string;
  lostReason: string;
  ownerId: string | null;
  notes: string;
  consentText: string;
  consentAt: string | null;
  mqlAt: string | null;
  sqlAt: string | null;
  customerAt: string | null;
  lostAt: string | null;
  /** O papel de quem consulta só vê o contato mascarado. */
  contactMasked: boolean;
  events: LeadEvent[];
}

type LeadRow = {
  id: string;
  client_id: string;
  client_name: string;
  name: string;
  email: string | null;
  phone: string | null;
  source: LeadSource;
  campaign: string;
  stage: LeadStage;
  value: string | null;
  owner_name: string | null;
  received_at: Date;
  stage_changed_at: Date;
  anonymized_at: Date | null;
};

const LIST_COLUMNS = `l.id, l.client_id, c.name AS client_name, l.name, l.email, l.phone, l.source, l.campaign, l.stage, l.value,
  u.name AS owner_name, l.received_at, l.stage_changed_at, l.anonymized_at`;
const LIST_FROM = "FROM leads l JOIN clients c ON c.id = l.client_id LEFT JOIN users u ON u.id = l.owner_id";

function mapLead(r: LeadRow, masked: boolean): LeadListItem {
  return {
    id: r.id,
    clientId: r.client_id,
    clientName: r.client_name,
    name: r.name,
    email: masked ? maskEmail(r.email) : r.email,
    phone: masked ? maskPhone(r.phone) : formatPhone(r.phone) || null,
    source: r.source,
    campaign: r.campaign,
    stage: r.stage,
    value: r.value === null ? null : Number(r.value),
    ownerName: r.owner_name,
    receivedAt: r.received_at.toISOString(),
    stageChangedAt: r.stage_changed_at.toISOString(),
    anonymized: r.anonymized_at !== null,
  };
}

const FilterSchema = z.object({
  clientId: z.string().uuid().optional(),
  stage: z.enum(LEAD_STAGES).optional(),
  source: z.enum(LEAD_SOURCES).optional(),
  /** Id da pessoa responsável, ou "none" para os sem responsável. */
  ownerId: z.union([z.string().uuid(), z.literal("none")]).optional(),
  landingPageId: z.string().uuid().optional(),
  /** Só os recebidos nos últimos N dias. */
  days: z.number().int().min(1).max(3660).optional(),
  search: z.string().trim().max(100).optional(),
});
export type LeadFilters = z.input<typeof FilterSchema>;

function where(auth: AuthContext, raw: LeadFilters): { sql: string; params: unknown[] } {
  const parsed = FilterSchema.safeParse(raw);
  if (!parsed.success) throw new ValidationError("Filtro inválido.");
  const f = parsed.data;
  const params: unknown[] = [auth.organizationId];
  const sql = ["l.organization_id = $1"];
  const add = (cond: (n: string) => string, value: unknown) => {
    params.push(value);
    sql.push(cond(`$${params.length}`));
  };
  if (f.clientId) add((n) => `l.client_id = ${n}`, f.clientId);
  else sql.push("c.status <> 'archived'");
  if (f.stage) add((n) => `l.stage = ${n}`, f.stage);
  if (f.source) add((n) => `l.source = ${n}`, f.source);
  if (f.ownerId === "none") sql.push("l.owner_id IS NULL");
  else if (f.ownerId) add((n) => `l.owner_id = ${n}`, f.ownerId);
  if (f.landingPageId) add((n) => `l.landing_page_id = ${n}`, f.landingPageId);
  if (f.days) add((n) => `l.received_at >= now() - make_interval(days => ${n})`, f.days);
  if (f.search) {
    const like = `%${f.search.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    // Quem só vê o contato mascarado também não pode descobri-lo pela busca.
    if (!can(auth.role, "leads.contact")) add((n) => `app_plain(l.name) LIKE app_plain(${n})`, like);
    else {
      const digits = f.search.replace(/\D/g, "");
      params.push(like, digits.length >= 4 ? `%${digits}%` : null);
      const [t, d] = [`$${params.length - 1}`, `$${params.length}`];
      sql.push(`(app_plain(l.name) LIKE app_plain(${t}) OR l.email ILIKE ${t} OR l.phone LIKE ${d}::text)`);
    }
  }
  return { sql: sql.join(" AND "), params };
}

export const LEADS_PAGE = 50;

/** Colunas que ordenam a lista, com o sentido do primeiro clique. */
export const LEAD_SORTS = {
  nome: "asc",
  cliente: "asc",
  etapa: "asc",
  origem: "asc",
  responsavel: "asc",
  tempo: "desc",
  valor: "desc",
  recebido: "desc",
} as const satisfies Record<string, Sort["dir"]>;
export type LeadSortKey = keyof typeof LEAD_SORTS;

const ORDER: Record<LeadSortKey, string> = {
  nome: "lower(l.name)",
  cliente: "lower(c.name)",
  etapa: `array_position(ARRAY[${LEAD_STAGES.map((s) => `'${s}'`).join(",")}]::text[], l.stage)`,
  origem: "l.source",
  responsavel: "lower(u.name)",
  // Mais tempo na etapa = mudança mais antiga.
  tempo: "(now() - l.stage_changed_at)",
  valor: "l.value",
  recebido: "l.received_at",
};

/** Leads que a pessoa acessa; sem ordem escolhida, do mais recente para o mais antigo. */
export async function listLeads(
  auth: AuthContext,
  filters: LeadFilters & { page?: number; sort?: Sort<LeadSortKey> } = {},
): Promise<{ items: LeadListItem[]; total: number; pageSize: number }> {
  assertCan(auth.role, "leads.view");
  const { page = 1, sort, ...f } = filters;
  const w = where(auth, f);
  const order = sort ? `${ORDER[sort.key]} ${sort.dir === "asc" ? "ASC" : "DESC"} NULLS LAST, ` : "";
  const masked = !can(auth.role, "leads.contact");
  return withTx(userCtx(auth.userId), async (tx) => {
    const { n } = await one<{ n: number }>(tx, `SELECT count(*)::int AS n ${LIST_FROM} WHERE ${w.sql}`, w.params);
    const rows = await many<LeadRow>(
      tx,
      `SELECT ${LIST_COLUMNS} ${LIST_FROM} WHERE ${w.sql} ORDER BY ${order}l.received_at DESC, l.id LIMIT ${LEADS_PAGE} OFFSET $${w.params.length + 1}`,
      [...w.params, (Math.max(1, Math.floor(page)) - 1) * LEADS_PAGE],
    );
    return { items: rows.map((r) => mapLead(r, masked)), total: n, pageSize: LEADS_PAGE };
  });
}

export async function getLead(auth: AuthContext, leadId: string): Promise<LeadDetail> {
  assertCan(auth.role, "leads.view");
  if (!z.string().uuid().safeParse(leadId).success) throw new NotFoundError("Lead não encontrado.");
  const masked = !can(auth.role, "leads.contact");
  return withTx(userCtx(auth.userId), async (tx) => {
    const r = await maybeOne<
      LeadRow & {
        entry: LeadEntry;
        utm_source: string;
        utm_medium: string;
        utm_campaign: string;
        utm_term: string;
        utm_content: string;
        landing_page_id: string | null;
        page_name: string | null;
        cta_text: string;
        lost_reason: string;
        owner_id: string | null;
        notes: string;
        consent_text: string;
        consent_at: Date | null;
        mql_at: Date | null;
        sql_at: Date | null;
        customer_at: Date | null;
        lost_at: Date | null;
      }
    >(
      tx,
      `SELECT ${LIST_COLUMNS}, l.entry, l.utm_source, l.utm_medium, l.utm_campaign, l.utm_term, l.utm_content, l.landing_page_id,
              p.name AS page_name, l.cta_text, l.lost_reason, l.owner_id, l.notes, l.consent_text, l.consent_at,
              l.mql_at, l.sql_at, l.customer_at, l.lost_at
       ${LIST_FROM} LEFT JOIN landing_pages p ON p.id = l.landing_page_id
       WHERE l.id = $1 AND l.organization_id = $2`,
      [leadId, auth.organizationId],
    );
    if (!r) throw new NotFoundError("Lead não encontrado.");
    const events = await many<{
      id: string;
      kind: LeadEvent["kind"];
      from_stage: LeadStage | null;
      to_stage: LeadStage | null;
      fields: string[];
      actor: string | null;
      created_at: Date;
    }>(
      tx,
      `SELECT e.id, e.kind, e.from_stage, e.to_stage, e.fields, u.name AS actor, e.created_at
       FROM lead_events e LEFT JOIN users u ON u.id = e.actor_id WHERE e.lead_id = $1 ORDER BY e.created_at DESC, e.id LIMIT 200`,
      [leadId],
    );
    return {
      ...mapLead(r, masked),
      entry: r.entry,
      utm: {
        source: r.utm_source,
        medium: r.utm_medium,
        campaign: r.utm_campaign,
        term: r.utm_term,
        content: r.utm_content,
      },
      landingPage: r.landing_page_id ? { id: r.landing_page_id, name: r.page_name ?? "" } : null,
      ctaText: r.cta_text,
      lostReason: r.lost_reason,
      ownerId: r.owner_id,
      notes: masked ? "" : r.notes,
      consentText: r.consent_text,
      consentAt: r.consent_at?.toISOString() ?? null,
      mqlAt: r.mql_at?.toISOString() ?? null,
      sqlAt: r.sql_at?.toISOString() ?? null,
      customerAt: r.customer_at?.toISOString() ?? null,
      lostAt: r.lost_at?.toISOString() ?? null,
      contactMasked: masked,
      events: events.map((e) => ({
        id: e.id,
        kind: e.kind,
        fromStage: e.from_stage,
        toStage: e.to_stage,
        fields: e.fields,
        actorName: e.actor,
        createdAt: e.created_at.toISOString(),
      })),
    };
  });
}

// ---------------------------------------------------------------------------
// Cadastro e edição
// ---------------------------------------------------------------------------

const text = (max: number) => z.string().trim().max(max, `No máximo ${max} caracteres.`).default("");

const contact = <T>(normalize: (v: string) => T | null, message: string) =>
  z
    .string()
    .trim()
    .default("")
    .transform((v, ctx): T | null => {
      if (!v) return null;
      const r = normalize(v);
      if (r === null) ctx.addIssue({ code: "custom", message });
      return r;
    });

const EditSchema = z.object({
  name: z.string().trim().min(1, "Informe o nome.").max(200),
  email: contact(normalizeEmail, "E-mail inválido."),
  phone: contact(normalizePhone, "Telefone inválido. Use DDD e número."),
  source: z.enum(LEAD_SOURCES, "Escolha a origem."),
  campaign: text(200),
  value: z
    .number("Valor inválido.")
    .min(0, "O valor não pode ser negativo.")
    .max(999_999_999_999)
    .nullable()
    .default(null),
  ownerId: z.string().uuid().nullable().default(null),
  notes: text(4000),
});
const CreateSchema = EditSchema.extend({
  clientId: z.string().uuid("Escolha o cliente."),
  stage: z.enum(LEAD_STAGES).default("lead"),
  landingPageId: z.string().uuid().nullable().default(null),
  utmSource: text(200),
  utmMedium: text(200),
  utmCampaign: text(200),
  utmTerm: text(200),
  utmContent: text(200),
  /** Como a pessoa autorizou o contato (ex.: "Autorizou por WhatsApp"). Vazio: sem registro. */
  consentText: text(1000),
});
export type CreateLeadInput = z.input<typeof CreateSchema>;
export type UpdateLeadInput = z.input<typeof EditSchema>;

function parse<S extends z.ZodType>(schema: S, raw: unknown): z.output<S> {
  const p = schema.safeParse(raw);
  if (p.success) return p.data;
  const fieldErrors: Record<string, string> = {};
  for (const i of p.error.issues) fieldErrors[String(i.path[0])] ??= i.message;
  throw new ValidationError(p.error.issues[0]!.message, fieldErrors);
}

/** Uma gravação de leads por vez em cada cliente: a conferência de repetidos vale de fato. */
export async function lockClientLeads(tx: Queryable, clientId: string): Promise<void> {
  await tx.query("SELECT pg_advisory_xact_lock(hashtext('leads:' || $1::text))", [clientId]);
}

async function assertOwner(tx: Queryable, auth: AuthContext, clientId: string, ownerId: string): Promise<void> {
  const ok = await maybeOne(
    tx,
    `SELECT 1 FROM memberships m JOIN users u ON u.id = m.user_id AND u.is_active
     WHERE m.organization_id = $1 AND m.user_id = $2 AND m.deactivated_at IS NULL AND m.role <> 'viewer'
       AND (m.role IN ('owner', 'admin') OR EXISTS (SELECT 1 FROM client_access ca WHERE ca.client_id = $3 AND ca.user_id = $2))`,
    [auth.organizationId, ownerId, clientId],
  );
  if (!ok)
    throw new ValidationError("Essa pessoa não tem acesso a este cliente.", { ownerId: "Escolha outra pessoa." });
}

async function assertNewContact(
  tx: Queryable,
  clientId: string,
  email: string | null,
  phone: string | null,
  exceptId: string | null = null,
): Promise<void> {
  const dup = await maybeOne<{ name: string; by_email: boolean }>(
    tx,
    `SELECT name, coalesce(email = $2, false) AS by_email FROM leads
     WHERE client_id = $1 AND (email = $2 OR phone = $3) AND id IS DISTINCT FROM $4::uuid LIMIT 1`,
    [clientId, email, phone, exceptId],
  );
  if (!dup) return;
  const field = dup.by_email ? "email" : "phone";
  throw new ConflictLeadError(
    `Já existe um lead deste cliente com este ${dup.by_email ? "e-mail" : "telefone"}: ${dup.name}.`,
    field,
  );
}

/** Contato repetido, com o campo a destacar no formulário. */
class ConflictLeadError extends ValidationError {
  constructor(message: string, field: "email" | "phone") {
    super(message, { [field]: message });
  }
}

const uniqueToConflict = (err: unknown): never => {
  if (pgErrorCode(err) === "23505") throw new ConflictError("Já existe um lead deste cliente com este contato.");
  throw err;
};

export async function addLeadEvent(
  tx: Queryable,
  e: {
    organizationId: string;
    clientId: string;
    leadId: string;
    kind: LeadEvent["kind"];
    from?: LeadStage | null;
    to?: LeadStage | null;
    fields?: string[];
    actorId?: string | null;
    intakeHash?: string | null;
  },
): Promise<void> {
  await tx.query(
    `INSERT INTO lead_events (organization_id, client_id, lead_id, kind, from_stage, to_stage, fields, actor_id, intake_hash)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [
      e.organizationId,
      e.clientId,
      e.leadId,
      e.kind,
      e.from ?? null,
      e.to ?? null,
      e.fields ?? [],
      e.actorId ?? null,
      e.intakeHash ?? null,
    ],
  );
}

const NO_TIMES = { mqlAt: null, sqlAt: null, customerAt: null, lostAt: null };

export async function createLead(auth: AuthContext, raw: CreateLeadInput): Promise<{ id: string }> {
  assertCan(auth.role, "leads.manage");
  const d = parse(CreateSchema, raw);
  const now = new Date();
  const t = stageTimes(NO_TIMES, d.stage, now);
  const r = await withTx(userCtx(auth.userId), async (tx) => {
    await requireClient(tx, auth, d.clientId);
    if (d.ownerId) await assertOwner(tx, auth, d.clientId, d.ownerId);
    let ctaText = "";
    if (d.landingPageId) {
      const page = await maybeOne<{ cta_text: string }>(
        tx,
        "SELECT cta_text FROM landing_pages WHERE id = $1 AND client_id = $2",
        [d.landingPageId, d.clientId],
      );
      if (!page)
        throw new ValidationError("Essa página não é deste cliente.", { landingPageId: "Escolha outra página." });
      ctaText = page.cta_text;
    }
    await lockClientLeads(tx, d.clientId);
    await assertNewContact(tx, d.clientId, d.email, d.phone);
    const lead = await one<{ id: string }>(
      tx,
      `INSERT INTO leads (organization_id, client_id, name, email, phone, source, entry, utm_source, utm_medium, utm_campaign, utm_term, utm_content,
                          campaign, landing_page_id, cta_text, stage, value, owner_id, notes, consent_text, consent_at,
                          received_at, mql_at, sql_at, customer_at, lost_at, stage_changed_at, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, 'manual', $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25, $21, $26)
       RETURNING id`,
      [
        auth.organizationId,
        d.clientId,
        d.name,
        d.email,
        d.phone,
        d.source,
        d.utmSource,
        d.utmMedium,
        d.utmCampaign,
        d.utmTerm,
        d.utmContent,
        d.campaign,
        d.landingPageId,
        ctaText,
        d.stage,
        d.value,
        d.ownerId,
        d.notes,
        d.consentText,
        d.consentText ? now : null,
        now,
        t.mqlAt,
        t.sqlAt,
        t.customerAt,
        t.lostAt,
        auth.userId,
      ],
    ).catch(uniqueToConflict);
    await addLeadEvent(tx, {
      organizationId: auth.organizationId,
      clientId: d.clientId,
      leadId: lead.id,
      kind: "created",
      to: d.stage,
      actorId: auth.userId,
    });
    await audit(tx, userActor(auth), {
      organizationId: auth.organizationId,
      clientId: d.clientId,
      action: "lead.created",
      entityType: "lead",
      entityId: lead.id,
      metadata: { entry: "manual", stage: d.stage },
    });
    return lead;
  });
  await emitEvent(auth.organizationId, "lead.created", {
    leadId: r.id,
    clientId: d.clientId,
    landingPageId: d.landingPageId,
  });
  await notifyLeadsAssigned(auth, d.ownerId, [r.id]);
  return r;
}

type Current = {
  client_id: string;
  stage: LeadStage;
  name: string;
  email: string | null;
  phone: string | null;
  source: LeadSource;
  campaign: string;
  value: string | null;
  owner_id: string | null;
  notes: string;
  lost_reason: string;
  landing_page_id: string | null;
  mql_at: Date | null;
  sql_at: Date | null;
  customer_at: Date | null;
  lost_at: Date | null;
  anonymized_at: Date | null;
};

async function lockLead(tx: Tx, auth: AuthContext, leadId: string): Promise<Current> {
  const r = z.string().uuid().safeParse(leadId).success
    ? await maybeOne<Current>(
        tx,
        `SELECT client_id, stage, name, email, phone, source, campaign, value, owner_id, notes, lost_reason, landing_page_id,
                mql_at, sql_at, customer_at, lost_at, anonymized_at
         FROM leads WHERE id = $1 AND organization_id = $2 FOR UPDATE`,
        [leadId, auth.organizationId],
      )
    : null;
  if (!r) throw new NotFoundError("Lead não encontrado.");
  return r;
}

const assertEditable = (l: Current) => {
  if (l.anonymized_at) throw new ConflictError("Este lead foi anonimizado e não muda mais.");
};

export async function updateLead(auth: AuthContext, leadId: string, raw: UpdateLeadInput): Promise<void> {
  assertCan(auth.role, "leads.manage");
  const d = parse(EditSchema, raw);
  const assigned = await withTx(userCtx(auth.userId), async (tx) => {
    const l = await lockLead(tx, auth, leadId);
    assertEditable(l);
    if (d.ownerId && d.ownerId !== l.owner_id) await assertOwner(tx, auth, l.client_id, d.ownerId);
    const changed = Object.entries({
      name: d.name !== l.name,
      email: d.email !== l.email,
      phone: d.phone !== l.phone,
      source: d.source !== l.source,
      campaign: d.campaign !== l.campaign,
      value: d.value !== (l.value === null ? null : Number(l.value)),
      owner: d.ownerId !== l.owner_id,
      notes: d.notes !== l.notes,
    })
      .filter(([, c]) => c)
      .map(([k]) => k);
    if (changed.length === 0) return false;
    if (changed.includes("email") || changed.includes("phone")) {
      await lockClientLeads(tx, l.client_id);
      await assertNewContact(tx, l.client_id, d.email, d.phone, leadId);
    }
    await tx
      .query(
        "UPDATE leads SET name = $2, email = $3, phone = $4, source = $5, campaign = $6, value = $7, owner_id = $8, notes = $9 WHERE id = $1",
        [leadId, d.name, d.email, d.phone, d.source, d.campaign, d.value, d.ownerId, d.notes],
      )
      .catch(uniqueToConflict);
    await addLeadEvent(tx, {
      organizationId: auth.organizationId,
      clientId: l.client_id,
      leadId,
      kind: "updated",
      fields: changed,
      actorId: auth.userId,
    });
    await audit(tx, userActor(auth), {
      organizationId: auth.organizationId,
      clientId: l.client_id,
      action: "lead.updated",
      entityType: "lead",
      entityId: leadId,
      metadata: { fields: changed },
    });
    return changed.includes("owner");
  });
  if (assigned) await notifyLeadsAssigned(auth, d.ownerId, [leadId]);
}

const StageSchema = z.object({
  stage: z.enum(LEAD_STAGES, "Etapa desconhecida."),
  lostReason: z.string().trim().max(300).default(""),
});

/** Move o lead no funil. Registra quem moveu, quando e de onde para onde. */
export async function changeLeadStage(
  auth: AuthContext,
  leadId: string,
  raw: z.input<typeof StageSchema>,
): Promise<{ changed: boolean }> {
  assertCan(auth.role, "leads.manage");
  const { stage, lostReason } = parse(StageSchema, raw);
  if (stage === "perdido" && lostReason.length < 2)
    throw new ValidationError("Diga o motivo da perda.", { lostReason: "Informe o motivo." });
  const r = await withTx(userCtx(auth.userId), async (tx) => {
    const l = await lockLead(tx, auth, leadId);
    assertEditable(l);
    if (l.stage === stage) return null;
    return moveStage(tx, auth, leadId, l, stage, lostReason);
  });
  if (!r) return { changed: false };
  await emitEvent(auth.organizationId, "lead.stage_changed", { leadId, ...r });
  return { changed: true };
}

async function moveStage(
  tx: Tx,
  auth: AuthContext,
  leadId: string,
  l: Current,
  stage: LeadStage,
  lostReason: string,
): Promise<{ clientId: string; landingPageId: string | null }> {
  const now = new Date();
  const t = stageTimes({ mqlAt: l.mql_at, sqlAt: l.sql_at, customerAt: l.customer_at, lostAt: l.lost_at }, stage, now);
  await tx.query(
    `UPDATE leads SET stage = $2, lost_reason = $3, mql_at = $4, sql_at = $5, customer_at = $6, lost_at = $7, stage_changed_at = $8 WHERE id = $1`,
    [leadId, stage, stage === "perdido" ? lostReason : "", t.mqlAt, t.sqlAt, t.customerAt, t.lostAt, now],
  );
  await addLeadEvent(tx, {
    organizationId: auth.organizationId,
    clientId: l.client_id,
    leadId,
    kind: "stage",
    from: l.stage,
    to: stage,
    actorId: auth.userId,
  });
  await audit(tx, userActor(auth), {
    organizationId: auth.organizationId,
    clientId: l.client_id,
    action: "lead.stage_changed",
    entityType: "lead",
    entityId: leadId,
    metadata: { from: l.stage, to: stage },
  });
  return { clientId: l.client_id, landingPageId: l.landing_page_id };
}

const BulkIds = z
  .array(z.string().uuid("Seleção inválida."))
  .min(1, "Selecione pelo menos um lead.")
  .max(200, "No máximo 200 leads por vez.");

/** Leads escolhidos que a pessoa acessa, travados em ordem fixa (evita impasse entre dois lotes). */
async function lockMany(tx: Tx, auth: AuthContext, ids: string[]): Promise<Array<{ id: string; l: Current }>> {
  const rows = await many<{ id: string }>(
    tx,
    "SELECT id FROM leads WHERE id = ANY($1::uuid[]) AND organization_id = $2 ORDER BY id",
    [parse(BulkIds, [...new Set(ids)]), auth.organizationId],
  );
  const out = [];
  for (const { id } of rows) out.push({ id, l: await lockLead(tx, auth, id) });
  return out;
}

export interface BulkResult {
  changed: number;
  /** Ficaram de fora: anonimizados ou de um cliente que a pessoa responsável não acessa. */
  skipped: number;
}

/** Move vários leads para a mesma etapa, com o mesmo registro de um por um. */
export async function bulkMoveLeads(
  auth: AuthContext,
  ids: string[],
  raw: z.input<typeof StageSchema>,
): Promise<BulkResult> {
  assertCan(auth.role, "leads.manage");
  const { stage, lostReason } = parse(StageSchema, raw);
  if (stage === "perdido" && lostReason.length < 2) throw new ValidationError("Diga o motivo da perda.");
  const { moved, skipped } = await withTx(userCtx(auth.userId), async (tx) => {
    const moved: Array<{ leadId: string; clientId: string; landingPageId: string | null }> = [];
    let skipped = 0;
    for (const { id, l } of await lockMany(tx, auth, ids)) {
      if (l.anonymized_at) skipped++;
      else if (l.stage !== stage) moved.push({ leadId: id, ...(await moveStage(tx, auth, id, l, stage, lostReason)) });
    }
    return { moved, skipped };
  });
  for (const m of moved) await emitEvent(auth.organizationId, "lead.stage_changed", m);
  return { changed: moved.length, skipped };
}

/** Passa vários leads para uma pessoa (ou tira o responsável). */
export async function bulkAssignLeads(auth: AuthContext, ids: string[], ownerId: string | null): Promise<BulkResult> {
  assertCan(auth.role, "leads.manage");
  if (ownerId !== null && !z.string().uuid().safeParse(ownerId).success) throw new ValidationError("Pessoa inválida.");
  const given: string[] = [];
  const result = await withTx(userCtx(auth.userId), async (tx) => {
    let changed = 0;
    let skipped = 0;
    const allowed = new Map<string, boolean>();
    for (const { id, l } of await lockMany(tx, auth, ids)) {
      if (l.anonymized_at) {
        skipped++;
        continue;
      }
      if (l.owner_id === ownerId) continue;
      if (ownerId && !allowed.has(l.client_id))
        allowed.set(
          l.client_id,
          await assertOwner(tx, auth, l.client_id, ownerId).then(
            () => true,
            (err) => {
              if (err instanceof ValidationError) return false;
              throw err;
            },
          ),
        );
      if (ownerId && !allowed.get(l.client_id)) {
        skipped++;
        continue;
      }
      await tx.query("UPDATE leads SET owner_id = $2 WHERE id = $1", [id, ownerId]);
      const entry = { organizationId: auth.organizationId, clientId: l.client_id };
      await addLeadEvent(tx, { ...entry, leadId: id, kind: "updated", fields: ["owner"], actorId: auth.userId });
      await audit(tx, userActor(auth), {
        ...entry,
        action: "lead.updated",
        entityType: "lead",
        entityId: id,
        metadata: { fields: ["owner"] },
      });
      given.push(id);
      changed++;
    }
    return { changed, skipped };
  });
  await notifyLeadsAssigned(auth, ownerId, given);
  return result;
}

/** Apaga vários leads e o histórico deles. Na auditoria ficam só os ids. */
export async function bulkDeleteLeads(auth: AuthContext, ids: string[]): Promise<number> {
  assertCan(auth.role, "leads.delete");
  return withTx(userCtx(auth.userId), async (tx) => {
    const rows = await lockMany(tx, auth, ids);
    await tx.query("DELETE FROM leads WHERE id = ANY($1::uuid[])", [rows.map((r) => r.id)]);
    for (const { id, l } of rows)
      await audit(tx, userActor(auth), {
        organizationId: auth.organizationId,
        clientId: l.client_id,
        action: "lead.deleted",
        entityType: "lead",
        entityId: id,
      });
    return rows.length;
  });
}

// ---------------------------------------------------------------------------
// Privacidade (LGPD)
// ---------------------------------------------------------------------------

/** Colunas com dado pessoal ou texto livre, zeradas na anonimização. Etapas, valor, origem e datas ficam. */
const ANONYMIZE = `name = 'Lead anonimizado', email = NULL, phone = NULL, notes = '', lost_reason = '', consent_text = '', consent_at = NULL,
  utm_term = '', utm_content = '', anonymized_at = now()`;

export async function anonymizeLead(auth: AuthContext, leadId: string): Promise<void> {
  assertCan(auth.role, "leads.delete");
  await withTx(userCtx(auth.userId), async (tx) => {
    const l = await lockLead(tx, auth, leadId);
    if (l.anonymized_at) return;
    await tx.query(`UPDATE leads SET ${ANONYMIZE} WHERE id = $1`, [leadId]);
    await addLeadEvent(tx, {
      organizationId: auth.organizationId,
      clientId: l.client_id,
      leadId,
      kind: "anonymized",
      actorId: auth.userId,
    });
    await audit(tx, userActor(auth), {
      organizationId: auth.organizationId,
      clientId: l.client_id,
      action: "lead.anonymized",
      entityType: "lead",
      entityId: leadId,
    });
  });
}

/** Apaga o lead e o histórico dele. Na auditoria fica só o id. */
export async function deleteLead(auth: AuthContext, leadId: string): Promise<void> {
  assertCan(auth.role, "leads.delete");
  await withTx(userCtx(auth.userId), async (tx) => {
    const l = await lockLead(tx, auth, leadId);
    await tx.query("DELETE FROM leads WHERE id = $1", [leadId]);
    await audit(tx, userActor(auth), {
      organizationId: auth.organizationId,
      clientId: l.client_id,
      action: "lead.deleted",
      entityType: "lead",
      entityId: leadId,
    });
  });
}

/**
 * Retenção (LEAD_RETENTION_MONTHS): anonimiza quem não virou cliente e está
 * sem mudança há mais tempo que o prazo. Sem a variável, não faz nada.
 */
export async function anonymizeOldLeads(): Promise<number> {
  const months = env().LEAD_RETENTION_MONTHS;
  if (!months) return 0;
  return withTx(systemCtx("leads.retention"), async (tx) => {
    const rows = await many<{ id: string; organization_id: string; client_id: string }>(
      tx,
      `UPDATE leads SET ${ANONYMIZE}
       WHERE anonymized_at IS NULL AND customer_at IS NULL AND updated_at < now() - make_interval(months => $1)
       RETURNING id, organization_id, client_id`,
      [months],
    );
    const byClient = new Map<string, { organizationId: string; n: number }>();
    for (const r of rows) {
      await addLeadEvent(tx, {
        organizationId: r.organization_id,
        clientId: r.client_id,
        leadId: r.id,
        kind: "anonymized",
      });
      const c = byClient.get(r.client_id) ?? { organizationId: r.organization_id, n: 0 };
      c.n++;
      byClient.set(r.client_id, c);
    }
    for (const [clientId, c] of byClient)
      await audit(
        tx,
        { type: "system" },
        {
          organizationId: c.organizationId,
          clientId,
          action: "lead.retention",
          entityType: "client",
          entityId: clientId,
          metadata: { leads: c.n, months },
        },
      );
    return rows.length;
  });
}

// ---------------------------------------------------------------------------
// Funil
// ---------------------------------------------------------------------------

export interface FunnelSummary {
  leads: number;
  paidLeads: number;
  mqls: number;
  sqls: number;
  customers: number;
  lost: number;
  toMql: MetricResult;
  toSql: MetricResult;
  toCustomer: MetricResult;
  overall: MetricResult;
  /** Tempo médio, em dias, entre etapas. Fora as etapas puladas; `null` sem nenhum caso. */
  daysToMql: number | null;
  daysToSql: number | null;
  daysToCustomer: number | null;
}

/** Conversão entre etapas e tempo em cada uma, dos leads recebidos no recorte. */
export async function funnelSummary(
  auth: AuthContext,
  filters: Pick<LeadFilters, "clientId" | "source" | "ownerId" | "landingPageId" | "days"> = {},
): Promise<FunnelSummary> {
  assertCan(auth.role, "leads.view");
  const w = where(auth, filters);
  const r = await withTx(userCtx(auth.userId), (tx) =>
    one<{
      leads: number;
      paid: number;
      mqls: number;
      sqls: number;
      customers: number;
      lost: number;
      d_mql: number | null;
      d_sql: number | null;
      d_customer: number | null;
    }>(
      tx,
      `SELECT count(*)::int AS leads, count(*) FILTER (WHERE l.source = ANY($${w.params.length + 1}::text[]))::int AS paid,
              count(l.mql_at)::int AS mqls, count(l.sql_at)::int AS sqls, count(l.customer_at)::int AS customers, count(l.lost_at)::int AS lost,
              (extract(epoch FROM avg(l.mql_at - l.received_at) FILTER (WHERE l.mql_at > l.received_at)) / 86400)::float8 AS d_mql,
              (extract(epoch FROM avg(l.sql_at - l.mql_at) FILTER (WHERE l.sql_at > l.mql_at)) / 86400)::float8 AS d_sql,
              (extract(epoch FROM avg(l.customer_at - l.sql_at) FILTER (WHERE l.customer_at > l.sql_at)) / 86400)::float8 AS d_customer
       FROM leads l JOIN clients c ON c.id = l.client_id WHERE ${w.sql}`,
      [...w.params, [...PAID_SOURCES]],
    ),
  );
  const inputs = { leads: r.leads, mqls: r.mqls, sqls: r.sqls, wonLeads: r.customers };
  return {
    leads: r.leads,
    paidLeads: r.paid,
    mqls: r.mqls,
    sqls: r.sqls,
    customers: r.customers,
    lost: r.lost,
    toMql: computeMetric("conv_mql", inputs),
    toSql: computeMetric("conv_sql", inputs),
    toCustomer: computeMetric("conv_cliente", inputs),
    overall: computeMetric("conv_total", inputs),
    daysToMql: r.d_mql,
    daysToSql: r.d_sql,
    daysToCustomer: r.d_customer,
  };
}
