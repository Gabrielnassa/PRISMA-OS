import { maybeOne, one, systemCtx, withTx } from "../db";
import { ValidationError } from "../errors";
import { sha256 } from "../crypto/secrets";
import { normalizeEmail, normalizePhone } from "@/lib/leads/contact";
import { sourceFromUtm } from "@/lib/leads/sources";
import { audit } from "./audit";
import { notifyNewLead } from "./notifications";
import { addLeadEvent, lockClientLeads } from "./leads";
import { hitRateLimit } from "./rate-limit";
import { emitEvent } from "./webhooks";

/**
 * Recebimento público de leads e visitas pelo endereço secreto de cada página
 * de destino. O endereço só grava: nunca devolve dados nem diz se o contato já
 * existia. Nada do que chega aqui vai para log.
 */

export interface IntakePage {
  id: string;
  organizationId: string;
  clientId: string;
  /** Origem (esquema + domínio + porta) da página: a única aceita no navegador e no redirecionamento. */
  origin: string;
  url: string;
  ctaText: string;
  consentText: string;
}

/** Limites por endereço de recebimento. */
export const INTAKE_LIMITS = {
  leadsPerMinute: 30,
  leadsPerDay: 1000,
  leadsPerIpPerHour: 20,
  visitsPerMinute: 1200,
} as const;

export const HONEYPOT_FIELD = "empresa_site";

/** Página ativa do token, ou `null` (inexistente, pausada ou de cliente arquivado são iguais para quem chama). */
export async function findIntakePage(token: string): Promise<IntakePage | null> {
  if (!/^[A-Za-z0-9_-]{32}$/.test(token)) return null;
  const r = await withTx(systemCtx("lead_intake.page"), (tx) =>
    maybeOne<{
      id: string;
      organization_id: string;
      client_id: string;
      url: string;
      cta_text: string;
      consent_text: string;
    }>(
      tx,
      `SELECT p.id, p.organization_id, p.client_id, p.url, p.cta_text, p.consent_text
       FROM landing_pages p JOIN clients c ON c.id = p.client_id WHERE p.token_hash = $1 AND p.active AND c.status <> 'archived'`,
      [sha256(token)],
    ),
  );
  if (!r) return null;
  return {
    id: r.id,
    organizationId: r.organization_id,
    clientId: r.client_id,
    origin: new URL(r.url).origin,
    url: r.url,
    ctaText: r.cta_text,
    consentText: r.consent_text,
  };
}

/** Destino depois do envio: só dentro da origem da própria página. */
export function safeRedirect(page: IntakePage, raw: string): string | null {
  if (!raw) return null;
  try {
    const u = new URL(raw, page.url);
    return u.origin === page.origin && !u.username && !u.password ? u.toString() : null;
  } catch {
    return null;
  }
}

const NAMES = {
  name: ["nome", "name", "nome_completo", "full_name"],
  email: ["email", "e-mail", "e_mail"],
  phone: ["telefone", "whatsapp", "celular", "phone", "phone_number", "tel"],
  message: ["mensagem", "message", "observacoes"],
  campaign: ["campanha", "campaign"],
  consent: ["consentimento", "consent"],
  utmSource: ["utm_source"],
  utmMedium: ["utm_medium"],
  utmCampaign: ["utm_campaign"],
  utmTerm: ["utm_term"],
  utmContent: ["utm_content"],
} as const;

/** Campos conhecidos do envio, cortados no tamanho que o banco aceita. O resto é ignorado. */
function readFields(raw: Record<string, unknown>) {
  const lower = new Map(Object.entries(raw).map(([k, v]) => [k.trim().toLowerCase(), v]));
  const get = (names: readonly string[], max: number) => {
    for (const n of names) {
      const v = lower.get(n);
      if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") {
        // Sem caracteres de controle (o Postgres recusa \0), mantendo quebras de linha.
        const s = String(v)
          .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "")
          .trim();
        if (s) return s.slice(0, max);
      }
    }
    return "";
  };
  return {
    name: get(NAMES.name, 200),
    email: get(NAMES.email, 300),
    phone: get(NAMES.phone, 60),
    message: get(NAMES.message, 4000),
    campaign: get(NAMES.campaign, 200),
    consent: get(NAMES.consent, 1000),
    utmSource: get(NAMES.utmSource, 200),
    utmMedium: get(NAMES.utmMedium, 200),
    utmCampaign: get(NAMES.utmCampaign, 200),
    utmTerm: get(NAMES.utmTerm, 200),
    utmContent: get(NAMES.utmContent, 200),
    honeypot: get([HONEYPOT_FIELD], 100),
    redirect: get(["_redirect"], 2000),
    idempotencyKey: get(["_id", "idempotency_key"], 200),
  };
}

/** Limites conferidos antes de ler o corpo. */
export async function checkLeadLimits(page: IntakePage, ip: string | null): Promise<void> {
  await hitRateLimit(`lead:${page.id}:min`, INTAKE_LIMITS.leadsPerMinute, 60);
  await hitRateLimit(`lead:${page.id}:day`, INTAKE_LIMITS.leadsPerDay, 86_400);
  if (ip) await hitRateLimit(`lead:${page.id}:ip:${sha256(`${page.id}:${ip}`)}`, INTAKE_LIMITS.leadsPerIpPerHour, 3600);
}

const REFUSED = /^(false|0|off|n|no|nao|não)$/i;

/**
 * Grava o lead. Contato que já existe no cliente não duplica: entra no
 * histórico como novo envio. Quem chama recebe a mesma resposta nos dois casos.
 */
export async function receiveLead(
  page: IntakePage,
  raw: Record<string, unknown>,
  headerKey: string | null = null,
): Promise<{ redirect: string | null }> {
  const f = readFields(raw);
  const redirect = safeRedirect(page, f.redirect);
  // Campo escondido preenchido: robô. Recebe a mesma resposta e nada é gravado.
  if (f.honeypot) return { redirect };
  const email = f.email ? normalizeEmail(f.email) : null;
  const phone = f.phone ? normalizePhone(f.phone) : null;
  if (f.email && !email && !phone) throw new ValidationError("E-mail inválido.", { email: "E-mail inválido." });
  if (f.phone && !phone && !email)
    throw new ValidationError("Telefone inválido. Use DDD e número.", { telefone: "Telefone inválido." });
  if (!email && !phone)
    throw new ValidationError("Informe e-mail ou telefone.", { email: "Informe e-mail ou telefone." });
  // Um dos dois serve para responder; o outro, escrito errado, fica anotado em vez de sumir.
  const notes = [
    f.message,
    f.email && !email ? `E-mail informado: ${f.email}` : "",
    f.phone && !phone ? `Telefone informado: ${f.phone}` : "",
  ]
    .filter(Boolean)
    .join("\n");
  const key = (headerKey?.trim() || f.idempotencyKey).slice(0, 200);
  const intakeHash = key ? sha256(`${page.id}:${key}`) : null;
  const consented = f.consent !== "" && !REFUSED.test(f.consent);

  const created = await withTx(systemCtx("lead_intake.receive"), async (tx) => {
    await lockClientLeads(tx, page.clientId);
    if (intakeHash && (await maybeOne(tx, "SELECT 1 FROM lead_events WHERE intake_hash = $1", [intakeHash])))
      return null;
    const base = { organizationId: page.organizationId, clientId: page.clientId };
    const existing = await maybeOne<{ id: string; recent: boolean }>(
      tx,
      `SELECT l.id, EXISTS (SELECT 1 FROM lead_events e WHERE e.lead_id = l.id AND e.kind IN ('created', 'resubmitted') AND e.created_at > now() - interval '10 minutes') AS recent
       FROM leads l WHERE l.client_id = $1 AND (l.email = $2 OR l.phone = $3) LIMIT 1`,
      [page.clientId, email, phone],
    );
    if (existing) {
      // Clique duplo no botão não vira novo envio.
      if (!existing.recent) await addLeadEvent(tx, { ...base, leadId: existing.id, kind: "resubmitted", intakeHash });
      return null;
    }
    const lead = await one<{ id: string }>(
      tx,
      `INSERT INTO leads (organization_id, client_id, name, email, phone, source, entry, utm_source, utm_medium, utm_campaign, utm_term, utm_content,
                          campaign, landing_page_id, cta_text, notes, consent_text, consent_at)
       VALUES ($1, $2, $3, $4, $5, $6, 'form', $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17) RETURNING id`,
      [
        page.organizationId,
        page.clientId,
        f.name || "Sem nome",
        email,
        phone,
        sourceFromUtm(f.utmSource, f.utmMedium),
        f.utmSource,
        f.utmMedium,
        f.utmCampaign,
        f.utmTerm,
        f.utmContent,
        f.campaign || f.utmCampaign,
        page.id,
        page.ctaText,
        notes.slice(0, 4000),
        consented ? page.consentText || "Aceite marcado no formulário da página." : "",
        consented ? new Date() : null,
      ],
    );
    await addLeadEvent(tx, { ...base, leadId: lead.id, kind: "created", to: "lead", intakeHash });
    await audit(
      tx,
      { type: "system" },
      { ...base, action: "lead.created", entityType: "lead", entityId: lead.id, metadata: { entry: "form" } },
    );
    return lead.id;
  });
  if (created) {
    await notifyNewLead({ ...page, leadId: created, name: f.name });
    await emitEvent(page.organizationId, "lead.created", {
      leadId: created,
      clientId: page.clientId,
      landingPageId: page.id,
    });
  }
  return { redirect };
}

/** Soma uma visita no dia (horário de Brasília), separada pelo texto do botão em uso. */
export async function recordVisit(page: IntakePage): Promise<void> {
  await hitRateLimit(`visit:${page.id}:min`, INTAKE_LIMITS.visitsPerMinute, 60);
  await withTx(systemCtx("lead_intake.visit"), (tx) =>
    tx.query(
      `INSERT INTO landing_page_visits (landing_page_id, organization_id, client_id, day, cta_text, visits)
       VALUES ($1, $2, $3, (now() AT TIME ZONE 'America/Sao_Paulo')::date, $4, 1)
       ON CONFLICT (landing_page_id, day, cta_text) DO UPDATE SET visits = landing_page_visits.visits + 1`,
      [page.id, page.organizationId, page.clientId, page.ctaText],
    ),
  );
}
