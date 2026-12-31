import { many, one, userCtx, withTx, type Queryable } from "../db";
import type { AuthContext } from "../auth/types";
import { assertCan } from "../authz/permissions";
import { ValidationError } from "../errors";
import { formatPhone } from "@/lib/leads/contact";
import { decodeCsv, LEAD_COLUMNS, parseLeadsCsv, toCsv, type ImportRow } from "@/lib/leads/csv";
import { SOURCE_LABELS, sourceFromUtm, type LeadSource } from "@/lib/leads/sources";
import { STAGE_LABELS, stageTimes, type LeadStage } from "@/lib/leads/stages";
import { audit, userActor } from "./audit";
import { requireClient } from "./clients";
import { lockClientLeads } from "./leads";

/**
 * Importação e exportação de leads em CSV. A importação tem dois passos: a
 * conferência mostra cada linha com o erro dela, sem gravar nada; a
 * confirmação lê o mesmo arquivo de novo e grava só as linhas sem erro.
 */

const MAX_BYTES = 1_500_000;
const PREVIEW_ROWS = 200;

export interface ImportPreviewRow {
  line: number;
  name: string;
  email: string;
  phone: string;
  stage: LeadStage;
  errors: string[];
}

export interface ImportPreview {
  total: number;
  valid: number;
  /** Linhas com erro primeiro; no máximo 200 aparecem. */
  rows: ImportPreviewRow[];
  hidden: number;
  /** Colunas do arquivo que o sistema não usa. */
  ignored: string[];
}

function read(bytes: Uint8Array): { rows: ImportRow[]; ignored: string[] } {
  if (bytes.byteLength === 0) throw new ValidationError("Escolha um arquivo CSV.", { file: "Escolha um arquivo." });
  if (bytes.byteLength > MAX_BYTES) throw new ValidationError("O arquivo passa de 1,5 MB. Divida em partes menores.");
  // Planilha do Excel (.xlsx é um zip) ou outro arquivo binário.
  if (bytes[0] === 0x50 && bytes[1] === 0x4b)
    throw new ValidationError("Isto é uma planilha do Excel. Salve como CSV e envie de novo.");
  if (bytes.subarray(0, 4096).includes(0)) throw new ValidationError("O arquivo não é um CSV de texto.");
  const r = parseLeadsCsv(decodeCsv(bytes));
  if (!r.ok) throw new ValidationError(r.error);
  return r;
}

/** Marca as linhas cujo contato já existe no cliente. */
async function markExisting(tx: Queryable, clientId: string, rows: ImportRow[]): Promise<void> {
  const found = await many<{ email: string | null; phone: string | null }>(
    tx,
    "SELECT email, phone FROM leads WHERE client_id = $1 AND (email = ANY($2::text[]) OR phone = ANY($3::text[]))",
    [clientId, rows.flatMap((r) => r.lead.email ?? []), rows.flatMap((r) => r.lead.phone ?? [])],
  );
  const emails = new Set(found.map((f) => f.email));
  const phones = new Set(found.map((f) => f.phone));
  for (const r of rows) {
    if (r.lead.email && emails.has(r.lead.email)) r.errors.push("Já existe um lead com este e-mail");
    else if (r.lead.phone && phones.has(r.lead.phone)) r.errors.push("Já existe um lead com este telefone");
  }
}

export async function previewLeadImport(auth: AuthContext, clientId: string, file: Uint8Array): Promise<ImportPreview> {
  assertCan(auth.role, "leads.manage");
  const { rows, ignored } = read(file);
  await withTx(userCtx(auth.userId), async (tx) => {
    await requireClient(tx, auth, clientId);
    await markExisting(tx, clientId, rows);
  });
  const bad = rows.filter((r) => r.errors.length);
  const good = rows.filter((r) => !r.errors.length);
  const shown = [...bad, ...good].slice(0, PREVIEW_ROWS);
  return {
    total: rows.length,
    valid: good.length,
    hidden: rows.length - shown.length,
    ignored,
    rows: shown.map((r) => ({
      line: r.line,
      name: r.lead.name,
      email: r.lead.email ?? "",
      phone: formatPhone(r.lead.phone),
      stage: r.lead.stage,
      errors: r.errors,
    })),
  };
}

export async function importLeads(
  auth: AuthContext,
  clientId: string,
  file: Uint8Array,
): Promise<{ imported: number; skipped: number }> {
  assertCan(auth.role, "leads.manage");
  const { rows } = read(file);
  return withTx(userCtx(auth.userId), async (tx) => {
    await requireClient(tx, auth, clientId);
    await lockClientLeads(tx, clientId);
    await markExisting(tx, clientId, rows);
    const good = rows.filter((r) => !r.errors.length);
    if (good.length === 0)
      throw new ValidationError("Nenhuma linha pode ser importada. Corrija os erros e tente de novo.");
    const now = new Date();
    const records = good.map(({ lead: l }) => {
      const at = l.receivedAt && l.receivedAt < now ? l.receivedAt : now;
      const t = stageTimes({ mqlAt: null, sqlAt: null, customerAt: null, lostAt: null }, l.stage, at);
      return {
        name: l.name,
        email: l.email,
        phone: l.phone,
        source: l.source ?? (l.utmSource || l.utmMedium ? sourceFromUtm(l.utmSource, l.utmMedium) : "other"),
        campaign: l.campaign || l.utmCampaign,
        stage: l.stage,
        value: l.value,
        lost_reason: l.stage === "perdido" ? l.lostReason : "",
        notes: l.notes,
        utm_source: l.utmSource,
        utm_medium: l.utmMedium,
        utm_campaign: l.utmCampaign,
        utm_term: l.utmTerm,
        utm_content: l.utmContent,
        consent_text: l.consentText,
        consent_at: l.consentText ? (l.consentAt ?? null) : null,
        received_at: at,
        mql_at: t.mqlAt,
        sql_at: t.sqlAt,
        customer_at: t.customerAt,
        lost_at: t.lostAt,
      };
    });
    const { n } = await one<{ n: number }>(
      tx,
      `WITH ins AS (
         INSERT INTO leads (organization_id, client_id, entry, created_by, name, email, phone, source, campaign, stage, value, lost_reason, notes,
                            utm_source, utm_medium, utm_campaign, utm_term, utm_content, consent_text, consent_at,
                            received_at, mql_at, sql_at, customer_at, lost_at, stage_changed_at)
         SELECT $1, $2, 'import', $3, r.name, r.email, r.phone, r.source, r.campaign, r.stage, r.value, r.lost_reason, r.notes,
                r.utm_source, r.utm_medium, r.utm_campaign, r.utm_term, r.utm_content, r.consent_text, r.consent_at,
                r.received_at, r.mql_at, r.sql_at, r.customer_at, r.lost_at, r.received_at
         FROM jsonb_to_recordset($4::jsonb) AS r (name text, email text, phone text, source text, campaign text, stage text, value numeric,
              lost_reason text, notes text, utm_source text, utm_medium text, utm_campaign text, utm_term text, utm_content text,
              consent_text text, consent_at timestamptz, received_at timestamptz, mql_at timestamptz, sql_at timestamptz,
              customer_at timestamptz, lost_at timestamptz)
         RETURNING id, stage
       ), ev AS (
         INSERT INTO lead_events (organization_id, client_id, lead_id, kind, to_stage, actor_id)
         SELECT $1, $2, id, 'created', stage, $3 FROM ins RETURNING 1
       )
       SELECT count(*)::int AS n FROM ev`,
      [auth.organizationId, clientId, auth.userId, JSON.stringify(records)],
    );
    await audit(tx, userActor(auth), {
      organizationId: auth.organizationId,
      clientId,
      action: "lead.imported",
      entityType: "client",
      entityId: clientId,
      metadata: { leads: n, skipped: rows.length - n },
    });
    return { imported: n, skipped: rows.length - n };
  });
}

const dateTime = new Intl.DateTimeFormat("pt-BR", {
  dateStyle: "short",
  timeStyle: "short",
  timeZone: "America/Sao_Paulo",
});
const dt = (d: Date | null) => (d ? dateTime.format(d).replace(",", "") : "");

/** Todos os leads de um cliente, nas mesmas colunas que a importação lê. */
export async function exportLeadsCsv(auth: AuthContext, clientId: string): Promise<{ filename: string; csv: string }> {
  assertCan(auth.role, "leads.manage");
  return withTx(userCtx(auth.userId), async (tx) => {
    await requireClient(tx, auth, clientId);
    const { slug } = await one<{ slug: string }>(tx, "SELECT slug FROM clients WHERE id = $1", [clientId]);
    const rows = await many<{
      name: string;
      email: string | null;
      phone: string | null;
      source: LeadSource;
      campaign: string;
      stage: LeadStage;
      value: string | null;
      received_at: Date;
      lost_reason: string;
      notes: string;
      utm_source: string;
      utm_medium: string;
      utm_campaign: string;
      utm_term: string;
      utm_content: string;
      consent_text: string;
      consent_at: Date | null;
    }>(
      tx,
      `SELECT name, email, phone, source, campaign, stage, value, received_at, lost_reason, notes, utm_source, utm_medium, utm_campaign,
              utm_term, utm_content, consent_text, consent_at
       FROM leads WHERE client_id = $1 AND anonymized_at IS NULL ORDER BY received_at DESC, id`,
      [clientId],
    );
    await audit(tx, userActor(auth), {
      organizationId: auth.organizationId,
      clientId,
      action: "lead.exported",
      entityType: "client",
      entityId: clientId,
      metadata: { leads: rows.length },
    });
    const csv = toCsv([
      Object.values(LEAD_COLUMNS),
      ...rows.map((r) => [
        r.name,
        r.email ?? "",
        formatPhone(r.phone),
        SOURCE_LABELS[r.source],
        r.campaign,
        STAGE_LABELS[r.stage],
        r.value?.replace(".", ",") ?? "",
        dt(r.received_at),
        r.lost_reason,
        r.notes,
        r.utm_source,
        r.utm_medium,
        r.utm_campaign,
        r.utm_term,
        r.utm_content,
        r.consent_text,
        dt(r.consent_at),
      ]),
    ]);
    return { filename: `leads-${slug}.csv`, csv };
  });
}
