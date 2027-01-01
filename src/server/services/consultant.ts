import crypto from "node:crypto";
import { z } from "zod";
import { many, maybeOne, one, pgErrorCode, userCtx, withTx, type Queryable } from "../db";
import type { AuthContext } from "../auth/types";
import { assertCan, can } from "../authz/permissions";
import { providerStatus } from "../ai/gateway";
import { AppError, ConflictError, NotFoundError, ProviderNotConfiguredError, ValidationError } from "../errors";
import { enqueueJob, type Job } from "../jobs/queue";
import { assertAiAllowance, runAiSkill } from "../orchestrator";
import { buildClientContext } from "../orchestrator/context";
import { consultantReportSkill, consultantSkill, specialistSkills } from "../skills/consultant";
import { brandCompleteness } from "@/lib/brand";
import { AREA_LABELS, STALE_LEAD_DAYS, TONES, TONE_LABELS, assessClient, openingLine } from "@/lib/consultant/findings";
import type { CampaignFact, ClientFacts, Finding, PostFact, Tone } from "@/lib/consultant/findings";
import { SPECIALISTS, SPECIALIST_NAMES, unverifiedNumbers } from "@/lib/consultant/team";
import type { AnswerBody, Point, SpecialistId, TeamBody } from "@/lib/consultant/team";
import { FORMAT_LABELS, OBJECTIVE_LABELS, type ContentDocument, type ContentFormat } from "@/lib/content/document";
import type { Objective } from "@/lib/content/document";
import { STATUS_LABELS, type ContentStatus } from "@/lib/content/status";
import { PLATFORM_INFO } from "@/lib/ads/platforms";
import { ctrOf, formatPercent, formatPosition, OPPORTUNITY_INFO } from "@/lib/seo/opportunities";
import { VERDICT_LABELS } from "@/lib/ads/verdict";
import { dateInTimeZone } from "@/lib/ads/dates";
import { AGENCY_TIME_ZONE } from "@/lib/schedule-time";
import { slotLabel, slotReason } from "@/lib/best-time";
import { METRICS, formatMetric } from "@/lib/metrics";
import { audit, userActor } from "./audit";
import { listCampaigns } from "./ads-campaigns";
import { clientBestTimes } from "./best-time";
import { loadBrandProfile, requireClient } from "./clients";
import { getContent } from "./content";
import { currentMonth } from "./editorial";
import { funnelSummary } from "./leads";
import { partnerFacts } from "./partners";
import { getSeo, listSeo, type SeoDetail } from "./seo";
import { monthByClient, monthCalendar } from "./month";
import { RESULT_METRICS, getClientResults } from "./results";

/**
 * Consultor: olha os dados de cada cliente e diz o que está ruim, o que dá
 * para melhorar e o que está bom. As observações por regra saem na hora, sem
 * IA e sem custo; a conversa e a análise da equipe usam a IA conectada. Ele só
 * recomenda: nada aqui aprova, publica, muda verba ou fala com o cliente.
 */

export const TEAM_JOB = "consultant.team";
const POST_DAYS = 60;
const HISTORY = 12;

// ---------------------------------------------------------------------------
// Fatos e observações por regra
// ---------------------------------------------------------------------------

/** Fatos dos clientes que a pessoa acessa (ou de um só). Arquivados ficam de fora. */
async function gatherFacts(
  auth: AuthContext,
  clientId: string | null,
  now: Date,
): Promise<Map<string, { name: string; facts: ClientFacts }>> {
  const today = dateInTimeZone(now, AGENCY_TIME_ZONE);
  const months = (await monthByClient(auth, currentMonth(now))).filter((m) => !clientId || m.clientId === clientId);
  const ids = months.map((m) => m.clientId);
  if (!ids.length) return new Map();
  const campaigns = can(auth.role, "ads.view")
    ? await listCampaigns(auth, { clientId: clientId ?? undefined }, now)
    : [];
  // Mais de um cliente: as oportunidades de cada site saem da consulta dele.
  const seo = new Map(
    await Promise.all(
      (can(auth.role, "seo.view") ? await listSeo(auth) : [])
        .filter((s) => s.window && ids.includes(s.site.clientId))
        .map(async (s) => [s.site.clientId, (await getSeo(auth, s.site.clientId))!] as const),
    ),
  );
  const db = await withTx(userCtx(auth.userId), async (tx) => {
    const brands = new Map<string, ReturnType<typeof brandCompleteness>>();
    for (const id of ids) brands.set(id, brandCompleteness((await loadBrandProfile(tx, id)).brand));
    return {
      brands,
      partners: can(auth.role, "partners.view") ? await partnerFacts(tx, ids, today) : new Map(),
      waiting: await many<{ client_id: string; id: string; title: string; days: number }>(
        tx,
        `SELECT a.client_id, ci.id, ci.title, floor(extract(epoch FROM now() - a.requested_at) / 86400)::int AS days
         FROM approvals a JOIN content_items ci ON ci.id = a.content_item_id
         WHERE a.client_id = ANY($1) AND a.status = 'pending' ORDER BY a.requested_at`,
        [ids],
      ),
      failed: await many<{ client_id: string; id: string; title: string }>(
        tx,
        "SELECT client_id, id, title FROM content_items WHERE client_id = ANY($1) AND status = 'failed' ORDER BY updated_at DESC",
        [ids],
      ),
      publications: await many<{
        client_id: string;
        failed: number;
        scheduled: number;
        last: string | null;
        connected: boolean;
      }>(
        tx,
        `SELECT c.id AS client_id,
                (SELECT count(*)::int FROM publications p WHERE p.client_id = c.id AND p.status = 'failed' AND p.updated_at > now() - interval '30 days') AS failed,
                (SELECT count(*)::int FROM publications p WHERE p.client_id = c.id AND p.status IN ('scheduled', 'publishing')) AS scheduled,
                (greatest((SELECT max(p.published_at) FROM publications p WHERE p.client_id = c.id AND p.status = 'published'),
                          (SELECT max(s.posted_at) FROM social_posts s WHERE s.client_id = c.id)) AT TIME ZONE $2)::date::text AS last,
                EXISTS (SELECT 1 FROM social_accounts a WHERE a.client_id = c.id AND a.status = 'active') AS connected
         FROM clients c WHERE c.id = ANY($1)`,
        [ids, AGENCY_TIME_ZONE],
      ),
      posts: await postsWithNumbers(tx, ids),
      adClients: await many<{ client_id: string }>(
        tx,
        "SELECT DISTINCT client_id FROM ad_accounts WHERE client_id = ANY($1)",
        [ids],
      ),
      advice: await many<{ id: string; recommendation: string }>(
        tx,
        "SELECT id, recommendation FROM ad_diagnoses WHERE id = ANY($1::uuid[])",
        [campaigns.flatMap((c) => c.diagnosisId ?? [])],
      ),
      leads: await many<{ client_id: string; open: number; stale: number; recent: number; customers: number }>(
        tx,
        `SELECT client_id, count(*) FILTER (WHERE stage IN ('lead', 'mql', 'sql'))::int AS open,
                count(*) FILTER (WHERE stage IN ('lead', 'mql', 'sql') AND stage_changed_at < now() - make_interval(days => $2))::int AS stale,
                count(*) FILTER (WHERE received_at > now() - interval '30 days')::int AS recent,
                count(*) FILTER (WHERE customer_at > now() - interval '30 days')::int AS customers
         FROM leads WHERE client_id = ANY($1) AND anonymized_at IS NULL GROUP BY client_id`,
        [ids, STALE_LEAD_DAYS],
      ),
    };
  });
  const adviceOf = new Map(db.advice.map((a) => [a.id, a.recommendation]));
  const of = <T extends { client_id: string }>(rows: T[], id: string) => rows.filter((r) => r.client_id === id);
  const seesLeads = can(auth.role, "leads.view");
  return new Map(
    months.map((m) => {
      const id = m.clientId;
      const pub = of(db.publications, id)[0];
      const leads = of(db.leads, id)[0];
      const facts: ClientFacts = {
        clientId: id,
        today,
        brand: db.brands.get(id)!,
        package: m.contracted,
        month: { produced: m.produced, approved: m.approvedThisMonth, plan: m.plan },
        waiting: of(db.waiting, id).map(({ id, title, days }) => ({ id, title, days })),
        failedPieces: of(db.failed, id).map(({ id, title }) => ({ id, title })),
        publications: {
          failed: pub?.failed ?? 0,
          scheduled: pub?.scheduled ?? 0,
          lastPublished: pub?.last ?? null,
          connected: pub?.connected ?? false,
        },
        posts: of(db.posts, id).map((p): PostFact => ({
          id: p.id,
          title: p.title,
          format: p.format,
          interactions: p.interactions,
          reach: p.reach,
        })),
        campaigns:
          can(auth.role, "ads.view") && db.adClients.some((a) => a.client_id === id)
            ? campaigns
                .filter((c) => c.clientId === id)
                // Recomendação já feita ou descartada não volta como pendência.
                .filter((c) => c.verdict === "boa" || c.verdict === "sem_dados" || c.diagnosisStatus === "open")
                .map((c): CampaignFact => ({
                  id: c.id,
                  name: c.name,
                  verdict: c.verdict,
                  summary: c.summary,
                  recommendation: (c.diagnosisId && adviceOf.get(c.diagnosisId)) || "Abra a campanha para ver a causa.",
                }))
            : null,
        seo: seoFacts(seo.get(id)),
        partners: db.partners.get(id) ?? null,
        funnel:
          seesLeads && leads
            ? { open: leads.open, stale: leads.stale, leads30d: leads.recent, customers30d: leads.customers }
            : null,
      };
      return [id, { name: m.name, facts }];
    }),
  );
}

const seoFacts = (s: SeoDetail | undefined): ClientFacts["seo"] =>
  s
    ? {
        clicks: s.now.clicks,
        before: s.before.clicks,
        opportunities: s.opportunities.map((o) => ({ title: OPPORTUNITY_INFO[o.kind].title, subject: o.subject })),
      }
    : null;

const postsWithNumbers = (tx: Queryable, ids: string[]) =>
  many<{
    client_id: string;
    id: string;
    title: string;
    format: string;
    caption: string;
    interactions: number;
    reach: number | null;
    at: Date;
  }>(
    tx,
    `SELECT p.client_id, ci.id, ci.title, ci.format, p.caption, p.published_at AS at, (p.metrics->>'reach')::float8 AS reach,
            (coalesce((p.metrics->>'likes')::numeric, 0) + coalesce((p.metrics->>'comments')::numeric, 0)
             + coalesce((p.metrics->>'shares')::numeric, 0) + coalesce((p.metrics->>'saves')::numeric, 0))::int AS interactions
     FROM publications p JOIN content_items ci ON ci.id = p.content_item_id
     WHERE p.client_id = ANY($1) AND p.status = 'published' AND p.metrics IS NOT NULL AND p.kind <> 'story'
       AND p.published_at > now() - make_interval(days => $2) ORDER BY p.published_at DESC`,
    [ids, POST_DAYS],
  );

export interface ClientAssessment {
  clientId: string;
  clientName: string;
  findings: Finding[];
  counts: Record<Tone, number>;
  opening: string;
}

const assessment = (clientId: string, name: string, facts: ClientFacts): ClientAssessment => {
  const findings = assessClient(facts);
  return {
    clientId,
    clientName: name,
    findings,
    counts: Object.fromEntries(TONES.map((t) => [t, findings.filter((f) => f.tone === t).length])) as Record<
      Tone,
      number
    >,
    opening: openingLine(name, findings),
  };
};

/** Observações por regra de um cliente. */
export async function assessOne(auth: AuthContext, clientId: string, now = new Date()): Promise<ClientAssessment> {
  await withTx(userCtx(auth.userId), (tx) => requireClient(tx, auth, clientId));
  const g = (await gatherFacts(auth, clientId, now)).get(clientId);
  if (!g) throw new ValidationError("Cliente arquivado não entra na análise.");
  return assessment(clientId, g.name, g.facts);
}

/** Todos os clientes, do que mais precisa de atenção para o que está melhor. */
export async function assessAll(auth: AuthContext, now = new Date()): Promise<ClientAssessment[]> {
  return [...(await gatherFacts(auth, null, now))]
    .map(([id, g]) => assessment(id, g.name, g.facts))
    .sort(
      (a, b) =>
        b.counts.ruim - a.counts.ruim ||
        b.counts.melhorar - a.counts.melhorar ||
        a.clientName.localeCompare(b.clientName, "pt-BR"),
    );
}

// ---------------------------------------------------------------------------
// O retrato do cliente que vai para a IA
// ---------------------------------------------------------------------------

const dm = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}`;
const block = (title: string, lines: string[]) => (lines.length ? `## ${title}\n${lines.join("\n")}` : "");
const clip = (s: string, max: number) => {
  const one = s.replace(/\s+/g, " ").trim();
  return one.length > max ? `${one.slice(0, max - 1)}…` : one;
};
const MAX_SITUATION = 29_000;

interface Snapshot {
  situation: string;
  findings: Finding[];
  hasCampaigns: boolean;
  hasLeads: boolean;
}

/** Só números já guardados e textos das peças. Dados pessoais de leads nunca entram. */
async function snapshot(auth: AuthContext, clientId: string, now: Date): Promise<Snapshot> {
  await withTx(userCtx(auth.userId), (tx) => requireClient(tx, auth, clientId));
  const g = (await gatherFacts(auth, clientId, now)).get(clientId);
  if (!g) throw new ValidationError("Cliente arquivado não entra na análise.");
  const { facts } = g;
  const findings = assessClient(facts);
  const month = currentMonth(now);
  const [entries, times, campaigns, funnel, results, seo] = await Promise.all([
    monthCalendar(auth, month, clientId),
    clientBestTimes(auth, clientId, now),
    facts.campaigns ? listCampaigns(auth, { clientId, period: "28" }, now) : [],
    facts.funnel ? funnelSummary(auth, { clientId, days: 90 }) : null,
    can(auth.role, "results.view") ? getClientResults(auth, clientId, { months: 3 }) : null,
    facts.seo ? getSeo(auth, clientId) : null,
  ]);
  const { posts, pieces } = await withTx(userCtx(auth.userId), async (tx) => ({
    posts: await postsWithNumbers(tx, [clientId]),
    pieces: await many<{
      title: string;
      format: ContentFormat;
      objective: Objective;
      status: ContentStatus;
      document: ContentDocument | null;
    }>(
      tx,
      `SELECT ci.title, ci.format, ci.objective, ci.status, v.document FROM content_items ci
       LEFT JOIN content_versions v ON v.id = coalesce(ci.approved_version_id, ci.current_version_id)
       WHERE ci.client_id = $1 AND ci.status <> 'archived' ORDER BY ci.created_at DESC LIMIT 12`,
      [clientId],
    ),
  }));
  const byResult = [...posts].sort((a, b) => b.interactions - a.interactions);
  const best = byResult.slice(0, 3);
  const worst = byResult.slice(3).slice(-3);
  const post = (p: (typeof posts)[number]) =>
    `- "${clip(p.title, 100)}" (${FORMAT_LABELS[p.format as ContentFormat] ?? p.format}, ${dm(p.at.toISOString())}): ${p.interactions} interações${p.reach === null ? "" : `, alcance ${p.reach}`}. Legenda: ${clip(p.caption, 400)}`;
  const money = (v: number, currency: string) => v.toLocaleString("pt-BR", { style: "currency", currency });

  const text = [
    `Cliente: ${g.name}. Hoje: ${facts.today}.`,
    block(
      "O que as regras do sistema encontraram",
      findings.map(
        (f) =>
          `- [${TONE_LABELS[f.tone]}] ${AREA_LABELS[f.area]}: ${f.title}. ${f.detail}${f.action ? ` Próximo passo: ${f.action}` : ""}`,
      ),
    ),
    block("Mês", [
      `- Pacote contratado: ${facts.package || "não informado"}. Produzidas: ${facts.month.produced}. Aprovadas: ${facts.month.approved}.`,
      `- Publicações agendadas: ${facts.publications.scheduled}. Última publicação: ${facts.publications.lastPublished ?? "nenhuma registrada"}. Rede conectada: ${facts.publications.connected ? "sim" : "não"}.`,
    ]),
    block(
      "Calendário do mês (pautas e publicações)",
      entries
        .slice(0, 40)
        .map(
          (e) =>
            `- ${dm(e.date)}: ${clip(e.title, 120)} (${e.format}, ${e.contentStatus ? STATUS_LABELS[e.contentStatus] : "planejada"})`,
        ),
    ),
    block(`Posts que mais renderam em ${POST_DAYS} dias (${posts.length} com números)`, best.map(post)),
    block("Posts que menos renderam", worst.map(post)),
    block(
      "Melhores horários para postar",
      times
        .filter((t) => t.accountId)
        .map(
          (t) =>
            `- ${t.networkLabel}, ${t.confidence === "inicial" ? `por estudo mundial da ${t.study.name}` : `por ${t.sample} posts do perfil`}: ${t.slots
              .slice(0, 3)
              .map((s) => `${slotLabel(s)} (${slotReason(s, t.study)})`)
              .join("; ")}`,
        ),
    ),
    block(
      "Campanhas de anúncios, últimos 28 dias",
      campaigns
        .slice(0, 25)
        .map(
          (c) =>
            `- "${clip(c.name, 120)}" (${PLATFORM_INFO[c.platform].name}): ${VERDICT_LABELS[c.verdict]}. ${c.summary} Gasto ${money(c.totals.spend, c.currency)}, ${c.totals.results} resultados${c.totals.cpa === null ? "" : `, custo por resultado ${money(c.totals.cpa, c.currency)}`}${c.totals.ctr === null ? "" : `, CTR ${c.totals.ctr.toLocaleString("pt-BR", { maximumFractionDigits: 2 })}%`}.`,
        ),
    ),
    seo?.window
      ? block(`Busca do Google, ${seo.window.since} a ${seo.window.until}`, [
          `- Cliques: ${seo.now.clicks} (antes ${seo.before.clicks}). Aparições: ${seo.now.impressions} (antes ${seo.before.impressions}). CTR: ${formatPercent(ctrOf(seo.now))}. Posição média: ${formatPosition(seo.now.position)}.${seo.ai ? ` Aparições nas respostas por IA: ${seo.ai.now.impressions}.` : ""}`,
          ...seo.opportunities
            .slice(0, 10)
            .map((o) => `- ${OPPORTUNITY_INFO[o.kind].title}: "${clip(o.subject, 120)}". ${clip(o.reason, 240)}`),
        ])
      : "",
    funnel && facts.funnel
      ? block("Funil, leads recebidos em 90 dias", [
          `- Leads: ${funnel.leads} (de anúncios: ${funnel.paidLeads}). MQL: ${funnel.mqls}. SQL: ${funnel.sqls}. Clientes: ${funnel.customers}. Perdidos: ${funnel.lost}.`,
          `- Em aberto agora: ${facts.funnel.open}. Sem andamento há ${STALE_LEAD_DAYS} dias ou mais: ${facts.funnel.stale}.`,
          `- Conversão: lead para MQL ${formatMetric("conv_mql", funnel.toMql.value)}, MQL para SQL ${formatMetric("conv_sql", funnel.toSql.value)}, SQL para cliente ${formatMetric("conv_cliente", funnel.toCustomer.value)}.`,
        ])
      : "",
    block(
      "Resultados por mês (— é dado não informado)",
      (results?.months ?? [])
        .filter((m) => RESULT_METRICS.some((id) => m.metrics[id].value !== null))
        .map(
          (m) =>
            `- ${m.month}: ${RESULT_METRICS.filter((id) => m.metrics[id].value !== null)
              .map((id) => `${METRICS[id].sigla} ${formatMetric(id, m.metrics[id].value)}`)
              .join(", ")}`,
        ),
    ),
    block(
      "Peças recentes",
      pieces.map(
        (p) =>
          `- "${clip(p.title, 100)}" (${FORMAT_LABELS[p.format]}, ${OBJECTIVE_LABELS[p.objective]}, ${STATUS_LABELS[p.status]})${p.document ? `. Abertura: ${clip(p.document.slides[0]?.fields.title ?? "", 140)}. Legenda: ${clip(p.document.caption, 260)}` : ""}`,
      ),
    ),
  ]
    .filter(Boolean)
    .join("\n\n");
  return {
    situation: text.length > MAX_SITUATION ? `${text.slice(0, MAX_SITUATION)}\n(cortado)` : text,
    findings,
    hasCampaigns: Boolean(facts.campaigns?.length),
    hasLeads: Boolean(facts.funnel),
  };
}

const forSkill = (findings: Finding[]) =>
  findings.slice(0, 40).map(({ tone, area, title, detail, action }) => ({ tone, area, title, detail, action }));

/** Texto da peça aberta na tela, para o Consultor opinar sobre ela. */
async function screenText(auth: AuthContext, contentId: string, clientId: string): Promise<string> {
  const c = await getContent(auth, contentId);
  if (c.clientId !== clientId) throw new NotFoundError("Peça não encontrada.");
  const d = c.current?.document;
  return [
    `Título: ${c.title}. ${FORMAT_LABELS[c.format]}, objetivo ${OBJECTIVE_LABELS[c.objective]}, ${STATUS_LABELS[c.status]}.`,
    `Briefing: ${clip(c.briefing.text, 1500)}`,
    ...(d?.slides ?? []).map(
      (s, i) =>
        `Lâmina ${i + 1}: ${Object.values(s.fields)
          .filter(Boolean)
          .map((t) => clip(t, 500))
          .join(" | ")}`,
    ),
    d ? `Legenda: ${clip(d.caption, 2200)}\nCTA: ${d.cta}\nHashtags: ${d.hashtags.join(" ")}` : "Ainda sem texto.",
  ]
    .join("\n")
    .slice(0, 12_000);
}

// ---------------------------------------------------------------------------
// Conversa
// ---------------------------------------------------------------------------

export interface ConsultantMessage {
  id: string;
  kind: "question" | "answer" | "team";
  status: "running" | "done" | "failed";
  text: string;
  body: AnswerBody | TeamBody | null;
  error: string | null;
  authorName: string | null;
  content: { id: string; title: string } | null;
  createdAt: string;
}

export interface ConsultantView extends ClientAssessment {
  messages: ConsultantMessage[];
  /** Peça aberta na tela, quando há. */
  screen: { id: string; title: string } | null;
  ai: { ready: boolean; demo: boolean };
  canAsk: boolean;
  /** Chave da próxima pergunta: enviar duas vezes não cobra duas vezes. */
  nextId: string;
}

async function openMessages(tx: Queryable, clientId: string): Promise<ConsultantMessage[]> {
  const rows = await many<{
    id: string;
    kind: ConsultantMessage["kind"];
    status: ConsultantMessage["status"];
    text: string;
    body: Record<string, unknown>;
    error: string | null;
    author: string | null;
    content_id: string | null;
    content_title: string | null;
    created_at: Date;
  }>(
    tx,
    `SELECT m.id, m.kind, m.status, m.text, m.body, m.error, u.name AS author, ci.id AS content_id, ci.title AS content_title, m.created_at
     FROM consultant_messages m JOIN consultant_threads t ON t.id = m.thread_id AND t.closed_at IS NULL
     LEFT JOIN users u ON u.id = m.created_by LEFT JOIN content_items ci ON ci.id = m.content_item_id
     WHERE m.client_id = $1 ORDER BY m.created_at DESC LIMIT 60`,
    [clientId],
  );
  return rows.reverse().map((r) => ({
    id: r.id,
    kind: r.kind,
    status: r.status,
    text: r.text,
    body: r.status === "done" && r.kind !== "question" ? (r.body as unknown as AnswerBody | TeamBody) : null,
    error: r.error,
    authorName: r.author,
    content: r.content_id ? { id: r.content_id, title: r.content_title ?? "" } : null,
    createdAt: r.created_at.toISOString(),
  }));
}

/** Tudo o que o painel mostra de um cliente: observações, conversa aberta e se dá para perguntar. */
export async function consultantView(
  auth: AuthContext,
  clientId: string,
  contentId: string | null = null,
): Promise<ConsultantView> {
  const [a, ai] = await Promise.all([
    assessOne(auth, clientId),
    providerStatus(auth.organizationId, "consultant.chat"),
  ]);
  const { messages, screen } = await withTx(userCtx(auth.userId), async (tx) => ({
    messages: await openMessages(tx, clientId),
    screen: contentId
      ? await maybeOne<{ id: string; title: string }>(
          tx,
          "SELECT id, title FROM content_items WHERE id = $1 AND client_id = $2",
          [contentId, clientId],
        )
      : null,
  }));
  return {
    ...a,
    messages,
    screen,
    ai: { ready: ai.configured, demo: ai.isDemo },
    canAsk: can(auth.role, "skills.run"),
    nextId: crypto.randomUUID(),
  };
}

const Uuid = z.string().uuid();

/** De qual cliente (e peça) é a tela aberta. `null` nos dois: tela sem cliente. */
export async function screenContext(
  auth: AuthContext,
  path: string,
): Promise<{ clientId: string | null; contentId: string | null }> {
  const url = new URL(path, "http://tela");
  const [, area = "", id = ""] = url.pathname.split("/");
  const none = { clientId: null, contentId: null };
  const asked = url.searchParams.get("cliente");
  return withTx(userCtx(auth.userId), async (tx) => {
    const TABLES: Record<string, string> = { conteudos: "content_items", campanhas: "ad_entities", leads: "leads" };
    if (Uuid.safeParse(id).success && TABLES[area]) {
      const row = await maybeOne<{ client_id: string }>(
        tx,
        `SELECT client_id FROM ${TABLES[area]} WHERE id = $1 AND organization_id = $2`,
        [id, auth.organizationId],
      );
      if (row) return { clientId: row.client_id, contentId: area === "conteudos" ? id : null };
    }
    const direct = ["clientes", "relatorios"].includes(area) && Uuid.safeParse(id).success ? id : asked;
    if (!direct || !Uuid.safeParse(direct).success) return none;
    const client = await maybeOne<{ id: string }>(
      tx,
      "SELECT id FROM clients WHERE id = $1 AND organization_id = $2 AND status <> 'archived'",
      [direct, auth.organizationId],
    );
    return client ? { clientId: client.id, contentId: null } : none;
  });
}

async function openThread(tx: Queryable, auth: AuthContext, clientId: string): Promise<string> {
  await tx.query(
    `INSERT INTO consultant_threads (organization_id, client_id, created_by) VALUES ($1, $2, $3)
     ON CONFLICT (client_id) WHERE closed_at IS NULL DO NOTHING`,
    [auth.organizationId, clientId, auth.userId],
  );
  return (
    await one<{ id: string }>(tx, "SELECT id FROM consultant_threads WHERE client_id = $1 AND closed_at IS NULL", [
      clientId,
    ])
  ).id;
}

async function requireAi(auth: AuthContext, task: string): Promise<void> {
  if (!(await providerStatus(auth.organizationId, task)).configured) throw new ProviderNotConfiguredError();
}

const textOf = (points: Point[]) => points.map((p) => `${p.title}. ${p.reason} ${p.action}`).join("\n");

const AskSchema = z.object({
  /** Gerado pelo formulário: enviar duas vezes não cobra duas vezes. */
  id: Uuid,
  clientId: Uuid,
  contentId: Uuid.nullable().default(null),
  question: z.string().trim().min(2, "Escreva a pergunta.").max(4000, "A pergunta passa de 4.000 caracteres."),
});

/** Pergunta e resposta na conversa aberta do cliente. A falha da IA fica registrada na conversa. */
export async function askConsultant(auth: AuthContext, raw: z.input<typeof AskSchema>): Promise<void> {
  assertCan(auth.role, "skills.run");
  const parsed = AskSchema.safeParse(raw);
  if (!parsed.success)
    throw new ValidationError(parsed.error.issues[0]!.message, { question: parsed.error.issues[0]!.message });
  const q = parsed.data;
  await requireAi(auth, "consultant.chat");
  const now = new Date();
  const snap = await snapshot(auth, q.clientId, now);
  const screen = q.contentId ? await screenText(auth, q.contentId, q.clientId) : "";
  const { created, threadId, history, brand } = await withTx(userCtx(auth.userId), async (tx) => {
    await requireClient(tx, auth, q.clientId);
    await assertAiAllowance(tx, auth, q.clientId);
    const threadId = await openThread(tx, auth, q.clientId);
    const history = (await openMessages(tx, q.clientId)).filter((m) => m.status === "done").slice(-HISTORY);
    const r = await tx.query(
      `INSERT INTO consultant_messages (id, thread_id, organization_id, client_id, kind, text, content_item_id, created_by)
       VALUES ($1, $2, $3, $4, 'question', $5, $6, $7) ON CONFLICT (id) DO NOTHING`,
      [q.id, threadId, auth.organizationId, q.clientId, q.question, q.contentId, auth.userId],
    );
    return {
      created: r.rowCount === 1,
      threadId,
      history: history.map((m) => ({
        from: m.kind === "question" ? ("pessoa" as const) : ("consultor" as const),
        text: `${m.text}${m.body?.points.length ? `\n${textOf(m.body.points)}` : ""}`.slice(0, 4000),
      })),
      brand: (await buildClientContext(tx, auth.organizationId, q.clientId)).text,
    };
  });
  if (!created) return;
  const save = (m: { status: "done" | "failed"; text: string; body: object; error: string | null }) =>
    withTx(userCtx(auth.userId), (tx) =>
      tx.query(
        `INSERT INTO consultant_messages (thread_id, organization_id, client_id, kind, status, text, body, error, content_item_id)
         VALUES ($1, $2, $3, 'answer', $4, $5, $6, $7, $8)`,
        [threadId, auth.organizationId, q.clientId, m.status, m.text, JSON.stringify(m.body), m.error, q.contentId],
      ),
    );
  try {
    const r = await runAiSkill(consultantSkill, {
      auth,
      clientId: q.clientId,
      contentItemId: q.contentId,
      idempotencyKey: `consultant:${q.id}`,
      input: { question: q.question, situation: snap.situation, screen, history, findings: forSkill(snap.findings) },
    });
    const source = [snap.situation, screen, brand, q.question, ...history.map((h) => h.text)].join("\n");
    const body: AnswerBody = {
      points: r.output.points,
      followUps: r.output.followUps,
      model: r.model,
      isDemo: r.isDemo,
      unverified: unverifiedNumbers(`${r.output.answer}\n${textOf(r.output.points)}`, source),
    };
    await save({ status: "done", text: r.output.answer.slice(0, 20_000), body, error: null });
  } catch (err) {
    if (!(err instanceof AppError)) {
      await save({ status: "failed", text: "", body: {}, error: "Falha interna. Tente perguntar de novo." });
      throw err;
    }
    await save({ status: "failed", text: "", body: {}, error: err.message.slice(0, 2000) });
  }
}

/** Encerra a conversa aberta; a próxima pergunta começa outra, sem o histórico. */
export async function closeConversation(auth: AuthContext, clientId: string): Promise<void> {
  assertCan(auth.role, "skills.run");
  await withTx(userCtx(auth.userId), async (tx) => {
    await requireClient(tx, auth, clientId);
    const running = await maybeOne(
      tx,
      "SELECT 1 FROM consultant_messages WHERE client_id = $1 AND kind = 'team' AND status = 'running'",
      [clientId],
    );
    if (running) throw new ConflictError("A análise da equipe ainda está em andamento. Espere terminar.");
    const r = await tx.query(
      "UPDATE consultant_threads SET closed_at = now() WHERE client_id = $1 AND closed_at IS NULL",
      [clientId],
    );
    if (r.rowCount)
      await audit(tx, userActor(auth), {
        action: "consultant.conversation_closed",
        organizationId: auth.organizationId,
        clientId,
        entityType: "client",
        entityId: clientId,
      });
  });
}

// ---------------------------------------------------------------------------
// Análise da equipe (em segundo plano)
// ---------------------------------------------------------------------------

/** O que fica guardado enquanto a equipe trabalha: a repetição usa a mesma entrada e não paga de novo. */
interface TeamInput {
  situation: string;
  findings: ReturnType<typeof forSkill>;
  specialists: SpecialistId[];
  skipped: TeamBody["skipped"];
}

/** Pede a análise da equipe: cada especialista que tem dados e, no fim, a conclusão do Consultor. */
export async function requestTeamAnalysis(auth: AuthContext, clientId: string): Promise<{ id: string }> {
  assertCan(auth.role, "skills.run");
  await requireAi(auth, "consultant.report");
  const snap = await snapshot(auth, clientId, new Date());
  const skipped: TeamBody["skipped"] = [
    ...(snap.hasCampaigns ? [] : [{ id: "traffic" as const, why: "Sem campanha lida das plataformas de anúncios." }]),
    ...(snap.hasLeads ? [] : [{ id: "funnel" as const, why: "Nenhum lead cadastrado." }]),
  ];
  const input: TeamInput = {
    situation: snap.situation,
    findings: forSkill(snap.findings),
    specialists: SPECIALISTS.filter((s) => !skipped.some((k) => k.id === s)),
    skipped,
  };
  try {
    return await withTx(userCtx(auth.userId), async (tx) => {
      await requireClient(tx, auth, clientId);
      await assertAiAllowance(tx, auth, clientId, input.specialists.length + 1);
      const threadId = await openThread(tx, auth, clientId);
      const m = await one<{ id: string }>(
        tx,
        `INSERT INTO consultant_messages (thread_id, organization_id, client_id, kind, status, body, created_by)
         VALUES ($1, $2, $3, 'team', 'running', $4, $5) RETURNING id`,
        [threadId, auth.organizationId, clientId, JSON.stringify(input), auth.userId],
      );
      await enqueueJob(tx, {
        organizationId: auth.organizationId,
        clientId,
        type: TEAM_JOB,
        payload: { messageId: m.id },
        idempotencyKey: `${TEAM_JOB}:${m.id}`,
        createdBy: auth.userId,
      });
      await audit(tx, userActor(auth), {
        action: "consultant.team_requested",
        organizationId: auth.organizationId,
        clientId,
        entityType: "client",
        entityId: clientId,
      });
      return m;
    });
  } catch (err) {
    if (pgErrorCode(err) === "23505") throw new ConflictError("Já há uma análise da equipe em andamento.");
    throw err;
  }
}

export async function handleTeamAnalysis(job: Job, auth: AuthContext): Promise<Record<string, unknown>> {
  const messageId = String(job.payload.messageId ?? "");
  const m = await withTx(userCtx(auth.userId), (tx) =>
    maybeOne<{ client_id: string; status: string; body: TeamInput }>(
      tx,
      "SELECT client_id, status, body FROM consultant_messages WHERE id = $1 AND kind = 'team'",
      [messageId],
    ),
  );
  if (!m || m.status !== "running") return { skipped: true };
  const input = m.body;
  const common = { auth, clientId: m.client_id, jobId: job.id };
  const settled = await Promise.allSettled(
    input.specialists.map((id) =>
      runAiSkill(specialistSkills[id], {
        ...common,
        idempotencyKey: `consultant:${messageId}:${id}`,
        input: { situation: input.situation, findings: input.findings },
      }),
    ),
  );
  const opinions = settled.flatMap((s, i) =>
    s.status === "fulfilled" ? [{ id: input.specialists[i]!, run: s.value }] : [],
  );
  const failures = settled.flatMap((s, i) =>
    s.status === "rejected" ? [{ id: input.specialists[i]!, error: s.reason as unknown }] : [],
  );
  // Com ninguém de pé, a tarefa falha (e a fila tenta de novo quando a causa é passageira).
  if (!opinions.length) throw failures[0]!.error;
  const report = await runAiSkill(consultantReportSkill, {
    ...common,
    idempotencyKey: `consultant:${messageId}:report`,
    input: {
      situation: input.situation,
      opinions: opinions.map((o) => ({
        name: SPECIALIST_NAMES[o.id],
        summary: o.run.output.summary,
        points: o.run.output.points,
      })),
    },
  });
  const out = report.output;
  await withTx(userCtx(auth.userId), async (tx) => {
    const brand = (await buildClientContext(tx, auth.organizationId, m.client_id)).text;
    const written = [
      out.verdict,
      textOf(out.points),
      ...out.plan.map((p) => `${p.step} ${p.why}`),
      ...opinions.map((o) => `${o.run.output.summary}\n${textOf(o.run.output.points)}`),
    ].join("\n");
    const body: TeamBody = {
      points: out.points,
      plan: out.plan,
      followUps: out.followUps,
      model: report.model,
      isDemo: report.isDemo,
      unverified: unverifiedNumbers(written, `${input.situation}\n${brand}`),
      specialists: opinions.map((o) => ({
        id: o.id,
        summary: o.run.output.summary,
        points: o.run.output.points,
        model: o.run.model,
      })),
      skipped: [
        ...input.skipped,
        ...failures.map((f) => ({ id: f.id, why: f.error instanceof AppError ? f.error.message : "Falha interna." })),
      ],
    };
    await tx.query("UPDATE consultant_messages SET status = 'done', text = $2, body = $3 WHERE id = $1", [
      messageId,
      out.verdict.slice(0, 20_000),
      JSON.stringify(body),
    ]);
  });
  return { specialists: opinions.length };
}

/** A fila desistiu: a análise aparece como falha na conversa. */
export async function markTeamFailed(tx: Queryable, job: Job, message: string): Promise<void> {
  await tx.query(
    "UPDATE consultant_messages SET status = 'failed', body = '{}'::jsonb, error = $2 WHERE id = $1 AND status = 'running'",
    [String(job.payload.messageId ?? ""), message.slice(0, 2000)],
  );
}
