import { z } from "zod";
import { many, maybeOne, one, userCtx, withTx } from "../db";
import type { AuthContext } from "../auth/types";
import { assertCan } from "../authz/permissions";
import { NotFoundError, ValidationError } from "../errors";
import { randomToken, sha256 } from "../crypto/secrets";
import { computeMetric, type MetricResult } from "@/lib/metrics";
import { audit, userActor } from "./audit";
import { requireClient } from "./clients";
import { publicBase } from "./integration-apps";

/**
 * Páginas de destino (LP) de cada cliente. Cada uma tem um endereço secreto
 * que recebe leads e visitas de qualquer site ou ferramenta de formulário
 * (services/lead-intake.ts). O endereço aparece uma vez, ao criar ou trocar:
 * no banco fica só o hash do token.
 */

export interface LandingPage {
  id: string;
  clientId: string;
  clientName: string;
  name: string;
  url: string;
  goal: string;
  ctaText: string;
  consentText: string;
  active: boolean;
  tokenAt: string;
  createdAt: string;
  /** Últimos 30 dias. */
  visits: number;
  leads: number;
  conversion: MetricResult;
}

export interface CtaPeriod {
  ctaText: string;
  from: string | null;
  to: string | null;
  visits: number;
  leads: number;
  conversion: MetricResult;
}

export interface LandingPageDetail extends LandingPage {
  /** Um registro por texto de botão já usado na página. */
  ctas: CtaPeriod[];
  /** Últimos 30 dias com movimento, do mais recente para o mais antigo. */
  days: Array<{ day: string; visits: number; leads: number }>;
}

/** Endereços para o site: receber o lead e contar a visita. Mostrados uma única vez. */
export interface IntakeUrls {
  leadUrl: string;
  visitUrl: string;
}

function intakeUrls(token: string): IntakeUrls {
  const base = publicBase().url;
  if (!base) throw new ValidationError("Defina APP_URL (o endereço do sistema) para gerar o endereço de recebimento.");
  const leadUrl = `${base}/api/publico/leads/${token}`;
  return { leadUrl, visitUrl: `${leadUrl}/visita` };
}

const conversion = (leads: number, visits: number) =>
  computeMetric("conv_pagina", { pageLeads: leads, pageVisits: visits });

type PageRow = {
  id: string;
  client_id: string;
  client_name: string;
  name: string;
  url: string;
  goal: string;
  cta_text: string;
  consent_text: string;
  active: boolean;
  token_at: Date;
  created_at: Date;
  visits: number;
  leads: number;
};

const SELECT = `SELECT p.id, p.client_id, c.name AS client_name, p.name, p.url, p.goal, p.cta_text, p.consent_text, p.active, p.token_at, p.created_at,
  (SELECT coalesce(sum(v.visits), 0)::int FROM landing_page_visits v WHERE v.landing_page_id = p.id AND v.day > (now() AT TIME ZONE 'America/Sao_Paulo')::date - 30) AS visits,
  (SELECT count(*)::int FROM leads l WHERE l.landing_page_id = p.id AND l.entry = 'form'
     AND (l.received_at AT TIME ZONE 'America/Sao_Paulo')::date > (now() AT TIME ZONE 'America/Sao_Paulo')::date - 30) AS leads
  FROM landing_pages p JOIN clients c ON c.id = p.client_id`;

const mapPage = (r: PageRow): LandingPage => ({
  id: r.id,
  clientId: r.client_id,
  clientName: r.client_name,
  name: r.name,
  url: r.url,
  goal: r.goal,
  ctaText: r.cta_text,
  consentText: r.consent_text,
  active: r.active,
  tokenAt: r.token_at.toISOString(),
  createdAt: r.created_at.toISOString(),
  visits: r.visits,
  leads: r.leads,
  conversion: conversion(r.leads, r.visits),
});

export async function listLandingPages(auth: AuthContext, clientId?: string): Promise<LandingPage[]> {
  assertCan(auth.role, "leads.view");
  return withTx(userCtx(auth.userId), async (tx) => {
    if (clientId) await requireClient(tx, auth, clientId);
    const rows = await many<PageRow>(
      tx,
      `${SELECT} WHERE p.organization_id = $1 AND ($2::uuid IS NULL OR p.client_id = $2) AND ($2::uuid IS NOT NULL OR c.status <> 'archived')
       ORDER BY lower(c.name), p.active DESC, lower(p.name)`,
      [auth.organizationId, clientId ?? null],
    );
    return rows.map(mapPage);
  });
}

export async function getLandingPage(auth: AuthContext, pageId: string): Promise<LandingPageDetail> {
  assertCan(auth.role, "leads.view");
  if (!z.string().uuid().safeParse(pageId).success) throw new NotFoundError("Página não encontrada.");
  return withTx(userCtx(auth.userId), async (tx) => {
    const r = await maybeOne<PageRow>(tx, `${SELECT} WHERE p.id = $1 AND p.organization_id = $2`, [
      pageId,
      auth.organizationId,
    ]);
    if (!r) throw new NotFoundError("Página não encontrada.");
    const ctas = await many<{
      cta_text: string;
      first: string | null;
      last: string | null;
      visits: number;
      leads: number;
    }>(
      tx,
      `WITH v AS (SELECT cta_text, min(day) AS first, max(day) AS last, sum(visits)::int AS visits FROM landing_page_visits WHERE landing_page_id = $1 GROUP BY cta_text),
            l AS (SELECT cta_text, min((received_at AT TIME ZONE 'America/Sao_Paulo')::date) AS first, max((received_at AT TIME ZONE 'America/Sao_Paulo')::date) AS last,
                         count(*)::int AS leads FROM leads WHERE landing_page_id = $1 AND entry = 'form' GROUP BY cta_text)
       SELECT cta_text, least(v.first, l.first)::text AS first, greatest(v.last, l.last)::text AS last,
              coalesce(v.visits, 0) AS visits, coalesce(l.leads, 0) AS leads
       FROM v FULL JOIN l USING (cta_text) ORDER BY greatest(v.last, l.last) DESC, cta_text`,
      [pageId],
    );
    const days = await many<{ day: string; visits: number; leads: number }>(
      tx,
      `WITH v AS (SELECT day, sum(visits)::int AS visits FROM landing_page_visits WHERE landing_page_id = $1 GROUP BY day),
            l AS (SELECT (received_at AT TIME ZONE 'America/Sao_Paulo')::date AS day, count(*)::int AS leads FROM leads
                  WHERE landing_page_id = $1 AND entry = 'form' GROUP BY 1)
       SELECT day::text AS day, coalesce(v.visits, 0) AS visits, coalesce(l.leads, 0) AS leads FROM v FULL JOIN l USING (day)
       ORDER BY day DESC LIMIT 30`,
      [pageId],
    );
    return {
      ...mapPage(r),
      ctas: ctas.map((c) => ({
        ctaText: c.cta_text,
        from: c.first,
        to: c.last,
        visits: c.visits,
        leads: c.leads,
        conversion: conversion(c.leads, c.visits),
      })),
      days,
    };
  });
}

const PageSchema = z.object({
  name: z.string().trim().min(2, "Informe o nome da página.").max(120),
  url: z
    .string()
    .trim()
    .max(2000)
    .refine((v) => {
      try {
        const u = new URL(v);
        return /^https?:$/.test(u.protocol) && !u.username && !u.password;
      } catch {
        return false;
      }
    }, "Informe o endereço completo, com https://.")
    .transform((v) => new URL(v).toString()),
  goal: z.string().trim().max(200).default(""),
  ctaText: z.string().trim().max(120).default(""),
  consentText: z.string().trim().max(1000).default(""),
  active: z.boolean().default(true),
});
export type LandingPageInput = z.input<typeof PageSchema>;

function parse(raw: LandingPageInput) {
  const p = PageSchema.safeParse(raw);
  if (p.success) return p.data;
  const i = p.error.issues[0]!;
  throw new ValidationError(i.message, { [String(i.path[0])]: i.message });
}

export async function createLandingPage(
  auth: AuthContext,
  clientId: string,
  raw: LandingPageInput,
): Promise<{ id: string } & IntakeUrls> {
  assertCan(auth.role, "leads.manage");
  const d = parse(raw);
  const token = randomToken(24);
  const urls = intakeUrls(token);
  return withTx(userCtx(auth.userId), async (tx) => {
    await requireClient(tx, auth, clientId);
    const r = await one<{ id: string }>(
      tx,
      `INSERT INTO landing_pages (organization_id, client_id, name, url, goal, cta_text, consent_text, active, token_hash, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id`,
      [
        auth.organizationId,
        clientId,
        d.name,
        d.url,
        d.goal,
        d.ctaText,
        d.consentText,
        d.active,
        sha256(token),
        auth.userId,
      ],
    );
    await audit(tx, userActor(auth), {
      organizationId: auth.organizationId,
      clientId,
      action: "landing_page.created",
      entityType: "landing_page",
      entityId: r.id,
      metadata: { title: d.name },
    });
    return { id: r.id, ...urls };
  });
}

async function change(
  auth: AuthContext,
  pageId: string,
  action: string,
  sql: string,
  params: unknown[],
): Promise<void> {
  assertCan(auth.role, "leads.manage");
  if (!z.string().uuid().safeParse(pageId).success) throw new NotFoundError("Página não encontrada.");
  await withTx(userCtx(auth.userId), async (tx) => {
    const r = await maybeOne<{ client_id: string; name: string }>(
      tx,
      `${sql} WHERE id = $1 AND organization_id = $2 RETURNING client_id, name`,
      [pageId, auth.organizationId, ...params],
    );
    if (!r) throw new NotFoundError("Página não encontrada.");
    await audit(tx, userActor(auth), {
      organizationId: auth.organizationId,
      clientId: r.client_id,
      action,
      entityType: "landing_page",
      entityId: pageId,
      metadata: { title: r.name },
    });
  });
}

/** Trocar o texto do botão (CTA) começa uma contagem nova, para comparar com a anterior. */
export async function updateLandingPage(auth: AuthContext, pageId: string, raw: LandingPageInput): Promise<void> {
  const d = parse(raw);
  await change(
    auth,
    pageId,
    "landing_page.updated",
    "UPDATE landing_pages SET name = $3, url = $4, goal = $5, cta_text = $6, consent_text = $7, active = $8",
    [d.name, d.url, d.goal, d.ctaText, d.consentText, d.active],
  );
}

/** Endereço novo; o anterior para de funcionar na hora. */
export async function rotateIntakeToken(auth: AuthContext, pageId: string): Promise<IntakeUrls> {
  const token = randomToken(24);
  const urls = intakeUrls(token);
  await change(
    auth,
    pageId,
    "landing_page.token_rotated",
    "UPDATE landing_pages SET token_hash = $3, token_at = now()",
    [sha256(token)],
  );
  return urls;
}

/** Apaga a página e as visitas. Os leads continuam, sem o vínculo. */
export async function deleteLandingPage(auth: AuthContext, pageId: string): Promise<void> {
  await change(auth, pageId, "landing_page.deleted", "DELETE FROM landing_pages", []);
}
