import { z } from "zod";
import { many, maybeOne, one, pgErrorCode, systemCtx, userCtx, withTx, type Queryable } from "../db";
import type { AuthContext } from "../auth/types";
import { assertCan } from "../authz/permissions";
import { ConflictError, IntegrationError, NotFoundError, RateLimitError, ValidationError } from "../errors";
import { SEARCH_CONSOLE_RECONNECT, type SearchRow } from "../integrations/search-console";
import { enqueueJob, type Job } from "../jobs/queue";
import { addDays, dateInTimeZone, hourInTimeZone, previousWindow, windowEnding } from "@/lib/ads/dates";
import { isBrandQuery, seoOpportunities, siteName, type Opportunity, type SeoRow } from "@/lib/seo/opportunities";
import { audit, userActor } from "./audit";
import { requireClient } from "./clients";
import { listAvailableSites, seoClient, withReconnect } from "./seo-connections";

/**
 * Números do site do cliente na busca do Google. Cada leitura traz os totais
 * por dia dos últimos 16 meses (tudo o que o Google guarda) e as buscas e
 * páginas dos últimos 28 dias com números fechados, com os 28 anteriores.
 * São poucas consultas, então cabe numa tarefa só e repetir nunca duplica.
 */

export const SEO_SYNC_JOB = "seo.sync";
export const SEO_WINDOW_DAYS = 28;
const HISTORY_DAYS = 480;
const ROW_LIMIT = 1000;
const PAIR_LIMIT = 5000;
const PAGES_PER_QUERY = 3;
const MANUAL_COOLDOWN_MIN = 15;
const DAILY_HOUR = 6;
const TIME_ZONE = "America/Sao_Paulo";
/** O Search Console conta os dias no fuso do Pacífico. */
const GOOGLE_TIME_ZONE = "America/Los_Angeles";

const isId = (id: string) => z.string().uuid().safeParse(id).success;

// ---------------------------------------------------------------------------
// Site de cada cliente
// ---------------------------------------------------------------------------

export interface SeoSite {
  id: string;
  clientId: string;
  siteUrl: string;
  name: string;
  isDemo: boolean;
  /** Tem uma conexão funcionando para ler este site. */
  connected: boolean;
  syncStatus: "pending" | "ok" | "error";
  lastSyncedAt: string | null;
  lastError: string | null;
  dataUntil: string | null;
}

type SiteRow = {
  id: string;
  client_id: string;
  connection_id: string | null;
  site_url: string;
  is_demo: boolean;
  sync_status: SeoSite["syncStatus"];
  last_synced_at: Date | null;
  last_error: string | null;
  data_until: string | null;
};
const SITE_COLUMNS =
  "s.id, s.client_id, s.connection_id, s.site_url, s.is_demo, s.sync_status, s.last_synced_at, s.last_error, s.data_until::text AS data_until";

/** A situação da conexão vem do contexto de sistema, só como sim ou não. */
async function activeConnections(organizationId: string): Promise<Set<string>> {
  const rows = await withTx(systemCtx("seo.connection_state"), (tx) =>
    many<{ id: string }>(tx, "SELECT id FROM seo_connections WHERE organization_id = $1 AND status = 'active'", [
      organizationId,
    ]),
  );
  return new Set(rows.map((r) => r.id));
}

const toSite = (r: SiteRow, active: Set<string>): SeoSite => ({
  id: r.id,
  clientId: r.client_id,
  siteUrl: r.site_url,
  name: siteName(r.site_url),
  isDemo: r.is_demo,
  connected: r.connection_id !== null && active.has(r.connection_id),
  syncStatus: r.sync_status,
  lastSyncedAt: r.last_synced_at?.toISOString() ?? null,
  lastError: r.last_error,
  dataUntil: r.data_until,
});

export async function linkSite(auth: AuthContext, clientId: string, siteUrl: string): Promise<{ siteId: string }> {
  assertCan(auth.role, "seo.manage");
  const site = (await listAvailableSites(auth)).find((s) => s.siteUrl === siteUrl);
  if (!site) throw new ValidationError("Escolha um site da lista. Se ele não aparece, já é de outro cliente.");
  return withTx(userCtx(auth.userId), async (tx) => {
    const client = await requireClient(tx, auth, clientId);
    if (client.status === "archived") throw new ConflictError("Cliente arquivado.");
    let row: { id: string };
    try {
      row = await one<{ id: string }>(
        tx,
        "INSERT INTO seo_sites (organization_id, client_id, connection_id, site_url, linked_by) VALUES ($1, $2, $3, $4, $5) RETURNING id",
        [auth.organizationId, clientId, site.connectionId, siteUrl, auth.userId],
      );
    } catch (err) {
      if (pgErrorCode(err) === "23505") throw new ConflictError("Este cliente já tem um site, ou o site já tem dono.");
      throw err;
    }
    await enqueueSync(
      tx,
      { ...site, organizationId: auth.organizationId, clientId, siteId: row.id },
      "first",
      auth.userId,
    );
    await audit(tx, userActor(auth), {
      organizationId: auth.organizationId,
      clientId,
      action: "seo.site_linked",
      entityType: "seo_site",
      entityId: row.id,
      metadata: { site: siteUrl },
    });
    return { siteId: row.id };
  });
}

/** Desliga o site: os números dele saem do sistema (no Google nada muda). */
export async function unlinkSite(auth: AuthContext, siteId: string): Promise<void> {
  assertCan(auth.role, "seo.manage");
  if (!isId(siteId)) throw new NotFoundError("Site não encontrado.");
  await withTx(userCtx(auth.userId), async (tx) => {
    const row = await maybeOne<{ client_id: string; site_url: string }>(
      tx,
      "DELETE FROM seo_sites WHERE id = $1 AND organization_id = $2 RETURNING client_id, site_url",
      [siteId, auth.organizationId],
    );
    if (!row) throw new NotFoundError("Site não encontrado.");
    await tx.query(
      `UPDATE jobs SET status = 'cancelled', finished_at = now()
       WHERE organization_id = $1 AND client_id = $2 AND type = $4 AND status = 'queued' AND payload->>'siteId' = $3`,
      [auth.organizationId, row.client_id, siteId, SEO_SYNC_JOB],
    );
    await audit(tx, userActor(auth), {
      organizationId: auth.organizationId,
      clientId: row.client_id,
      action: "seo.site_unlinked",
      entityType: "seo_site",
      entityId: siteId,
      metadata: { site: row.site_url },
    });
  });
}

// ---------------------------------------------------------------------------
// Leitura
// ---------------------------------------------------------------------------

const enqueueSync = (
  tx: Queryable,
  s: { organizationId: string; clientId: string; siteId: string },
  key: string,
  createdBy: string | null,
) =>
  enqueueJob(tx, {
    organizationId: s.organizationId,
    clientId: s.clientId,
    type: SEO_SYNC_JOB,
    payload: { siteId: s.siteId },
    idempotencyKey: `${SEO_SYNC_JOB}:${s.siteId}:${key}`,
    createdBy,
    maxAttempts: 5,
  });

/** Uma leitura por dia e por site, a partir das 6h de Brasília. Pode ser chamada quantas vezes for preciso. */
export async function enqueueDueSeoSyncs(now: Date): Promise<number> {
  if (hourInTimeZone(now, TIME_ZONE) < DAILY_HOUR) return 0;
  const today = dateInTimeZone(now, TIME_ZONE);
  return withTx(systemCtx("seo.enqueue_due"), async (tx) => {
    const sites = await many<{ id: string; organization_id: string; client_id: string }>(
      tx,
      `SELECT s.id, s.organization_id, s.client_id FROM seo_sites s
       JOIN clients c ON c.id = s.client_id AND c.status <> 'archived'
       JOIN seo_connections n ON n.id = s.connection_id AND n.status = 'active'
       WHERE NOT s.is_demo AND s.created_at < $1::timestamptz - interval '1 hour'
         AND (s.last_synced_at IS NULL OR (s.last_synced_at AT TIME ZONE $2)::date < $3::date)`,
      [now.toISOString(), TIME_ZONE, today],
    );
    let queued = 0;
    for (const s of sites) {
      const { created } = await enqueueSync(
        tx,
        { organizationId: s.organization_id, clientId: s.client_id, siteId: s.id },
        today,
        null,
      );
      if (created) queued++;
    }
    return queued;
  });
}

/** "Atualizar agora", no máximo a cada 15 minutos por site. */
export async function requestSeoSync(auth: AuthContext, siteId: string, now = new Date()): Promise<void> {
  assertCan(auth.role, "seo.manage");
  if (!isId(siteId)) throw new NotFoundError("Site não encontrado.");
  await withTx(userCtx(auth.userId), async (tx) => {
    const s = await maybeOne<{
      client_id: string;
      connection_id: string | null;
      is_demo: boolean;
      manual_sync_at: Date | null;
    }>(
      tx,
      "SELECT client_id, connection_id, is_demo, manual_sync_at FROM seo_sites WHERE id = $1 AND organization_id = $2 FOR UPDATE",
      [siteId, auth.organizationId],
    );
    if (!s) throw new NotFoundError("Site não encontrado.");
    if (s.is_demo) throw new ConflictError("Estes são dados de demonstração: não há site para ler.");
    if (!s.connection_id)
      throw new ConflictError("Este site está sem conexão. Peça para a administração conectar em Integrações.");
    const waited = s.manual_sync_at ? (now.getTime() - s.manual_sync_at.getTime()) / 60_000 : Infinity;
    if (waited < MANUAL_COOLDOWN_MIN)
      throw new RateLimitError(
        `Atualização pedida há pouco. Tente de novo em ${Math.max(1, Math.ceil(MANUAL_COOLDOWN_MIN - waited))} min.`,
      );
    await tx.query(
      "UPDATE seo_sites SET manual_sync_at = $2, sync_status = 'pending', last_error = NULL WHERE id = $1",
      [siteId, now.toISOString()],
    );
    await enqueueSync(
      tx,
      { organizationId: auth.organizationId, clientId: s.client_id, siteId },
      `manual:${now.getTime()}`,
      auth.userId,
    );
  });
}

type StoredRow = {
  value: string;
  clicks: number;
  impressions: number;
  position: number | null;
  prev_clicks: number;
  prev_impressions: number;
  prev_position: number | null;
  pages: SeoRow["pages"];
};

function mergePeriods(now: SearchRow[], before: SearchRow[], pages = new Map<string, SeoRow["pages"]>()): StoredRow[] {
  const rows = new Map<string, StoredRow>();
  const row = (value: string) => {
    const found = rows.get(value);
    if (found) return found;
    const fresh: StoredRow = {
      value,
      clicks: 0,
      impressions: 0,
      position: null,
      prev_clicks: 0,
      prev_impressions: 0,
      prev_position: null,
      pages: pages.get(value) ?? [],
    };
    rows.set(value, fresh);
    return fresh;
  };
  const usable = (r: SearchRow) => Boolean(r.keys[0]) && r.keys[0]!.length <= 2000;
  for (const r of now.filter(usable))
    Object.assign(row(r.keys[0]!), { clicks: r.clicks, impressions: r.impressions, position: r.position });
  for (const r of before.filter(usable))
    Object.assign(row(r.keys[0]!), {
      prev_clicks: r.clicks,
      prev_impressions: r.impressions,
      prev_position: r.position,
    });
  return [...rows.values()];
}

export async function handleSeoSync(job: Job, now = new Date()): Promise<Record<string, unknown>> {
  const siteId = String(job.payload.siteId ?? "");
  const site = await withTx(systemCtx("seo.sync.start"), (tx) =>
    maybeOne<SiteRow & { organization_id: string }>(
      tx,
      `SELECT s.organization_id, ${SITE_COLUMNS} FROM seo_sites s WHERE s.id = $1 AND NOT s.is_demo`,
      [siteId],
    ),
  );
  if (!site) return { skipped: "site removido" };
  if (!site.connection_id)
    throw new IntegrationError(SEARCH_CONSOLE_RECONNECT, false, { providerCode: "token_invalid" });

  const read = await withReconnect(site.organization_id, site.connection_id, async () => {
    const client = await seoClient(site.organization_id, site.connection_id!);
    const today = dateInTimeZone(now, GOOGLE_TIME_ZONE);
    const history = { since: addDays(today, -HISTORY_DAYS), until: today, dimensions: ["date" as const], limit: 1000 };
    const all = await client.query(site.site_url, history);
    // As respostas por IA só existem para parte dos sites: sem elas, o resto continua valendo.
    const ai = await client.query(site.site_url, { ...history, scope: "generativeAi" }).catch((err: unknown) => {
      if (err instanceof IntegrationError && err.code === "bad_request") return [];
      throw err;
    });
    const until =
      all
        .map((r) => r.keys[0]!)
        .sort()
        .at(-1) ?? null;
    if (!until) return { all, ai, until, queries: [], pages: [] };
    const window = windowEnding(until, SEO_WINDOW_DAYS);
    const before = previousWindow(window);
    const list = (dimension: "query" | "page", w: { since: string; until: string }) =>
      client.query(site.site_url, { since: w.since, until: w.until, dimensions: [dimension], limit: ROW_LIMIT });
    const [qNow, qBefore, pNow, pBefore, pairs] = await Promise.all([
      list("query", window),
      list("query", before),
      list("page", window),
      list("page", before),
      client.query(site.site_url, {
        since: window.since,
        until: window.until,
        dimensions: ["query", "page"],
        limit: PAIR_LIMIT,
      }),
    ]);
    const byQuery = new Map<string, SeoRow["pages"]>();
    for (const r of pairs) {
      const [query, url] = r.keys as [string, string];
      byQuery.set(query, [...(byQuery.get(query) ?? []), { url, clicks: r.clicks, impressions: r.impressions }]);
    }
    for (const [query, urls] of byQuery)
      byQuery.set(query, urls.sort((a, b) => b.impressions - a.impressions).slice(0, PAGES_PER_QUERY));
    return { all, ai, until, queries: mergePeriods(qNow, qBefore, byQuery), pages: mergePeriods(pNow, pBefore) };
  });

  await withTx(systemCtx("seo.sync.save"), async (tx) => {
    // Trava o site: se ele foi desligado no meio, nada é gravado.
    const still = await maybeOne(tx, "SELECT id FROM seo_sites WHERE id = $1 FOR UPDATE", [siteId]);
    if (!still) return;
    const owner = [siteId, site.organization_id, site.client_id];
    for (const [scope, rows] of [
      ["all", read.all],
      ["ai", read.ai],
    ] as const)
      await tx.query(
        `INSERT INTO seo_daily (site_id, organization_id, client_id, scope, date, clicks, impressions, position)
         SELECT $1, $2, $3, $4, x.date, x.clicks, x.impressions, x.position
         FROM jsonb_to_recordset($5) AS x(date date, clicks bigint, impressions bigint, position numeric)
         ON CONFLICT (site_id, scope, date) DO UPDATE SET clicks = EXCLUDED.clicks, impressions = EXCLUDED.impressions, position = EXCLUDED.position`,
        [...owner, scope, JSON.stringify(rows.map(({ keys, ...r }) => ({ date: keys[0], ...r })))],
      );
    await tx.query("DELETE FROM seo_rows WHERE site_id = $1", [siteId]);
    for (const [kind, rows] of [
      ["query", read.queries],
      ["page", read.pages],
    ] as const)
      await tx.query(
        `INSERT INTO seo_rows (site_id, organization_id, client_id, kind, value, clicks, impressions, position, prev_clicks, prev_impressions, prev_position, pages)
         SELECT $1, $2, $3, $4, x.value, x.clicks, x.impressions, x.position, x.prev_clicks, x.prev_impressions, x.prev_position, x.pages
         FROM jsonb_to_recordset($5) AS x(value text, clicks bigint, impressions bigint, position numeric, prev_clicks bigint, prev_impressions bigint, prev_position numeric, pages jsonb)`,
        [...owner, kind, JSON.stringify(rows)],
      );
    await tx.query(
      "UPDATE seo_sites SET sync_status = 'ok', last_synced_at = $2, last_error = NULL, data_until = $3 WHERE id = $1",
      [siteId, now.toISOString(), read.until],
    );
  });
  return { days: read.all.length, queries: read.queries.length, pages: read.pages.length, until: read.until };
}

/** Falha definitiva: a tela mostra o motivo; os números anteriores ficam. */
export async function markSeoSyncFailed(tx: Queryable, job: Job, message: string): Promise<void> {
  const siteId = String(job.payload.siteId ?? "");
  if (isId(siteId))
    await tx.query("UPDATE seo_sites SET sync_status = 'error', last_error = $2 WHERE id = $1", [
      siteId,
      message.slice(0, 1000),
    ]);
}

// ---------------------------------------------------------------------------
// Consulta
// ---------------------------------------------------------------------------

export interface SeoTotals {
  clicks: number;
  impressions: number;
  /** Média ponderada pelas aparições. */
  position: number | null;
}

export interface SeoSummary {
  site: SeoSite;
  clientName: string;
  /** Período dos números: 28 dias até o último dia fechado. Nulo antes da primeira leitura. */
  window: { since: string; until: string } | null;
  now: SeoTotals;
  before: SeoTotals;
  /** Aparições e cliques nas respostas por IA do Google, já contados em `now`. */
  ai: { now: SeoTotals; before: SeoTotals } | null;
}

const ZERO: SeoTotals = { clicks: 0, impressions: 0, position: null };

async function summaries(tx: Queryable, auth: AuthContext, clientId: string | null, active: Set<string>) {
  const rows = await many<
    SiteRow & {
      client_name: string;
      totals: Array<{
        scope: "all" | "ai";
        period: "now" | "before";
        clicks: number;
        impressions: number;
        position: number | null;
      }>;
    }
  >(
    tx,
    `SELECT ${SITE_COLUMNS}, c.name AS client_name, coalesce(t.totals, '[]'::jsonb) AS totals
     FROM seo_sites s JOIN clients c ON c.id = s.client_id
     LEFT JOIN LATERAL (
       SELECT jsonb_agg(x) AS totals FROM (
         SELECT d.scope, CASE WHEN d.date > s.data_until - $3::int THEN 'now' ELSE 'before' END AS period,
                sum(d.clicks) AS clicks, sum(d.impressions) AS impressions,
                sum(d.position * d.impressions) FILTER (WHERE d.position IS NOT NULL)
                  / nullif(sum(d.impressions) FILTER (WHERE d.position IS NOT NULL), 0) AS position
         FROM seo_daily d WHERE d.site_id = s.id AND d.date <= s.data_until AND d.date > s.data_until - 2 * $3::int
         GROUP BY 1, 2) x
     ) t ON true
     WHERE s.organization_id = $1 AND ($2::uuid IS NULL OR s.client_id = $2) AND ($2::uuid IS NOT NULL OR c.status <> 'archived')
     ORDER BY lower(c.name)`,
    [auth.organizationId, clientId, SEO_WINDOW_DAYS],
  );
  return rows.map((r): SeoSummary => {
    const pick = (scope: "all" | "ai", period: "now" | "before"): SeoTotals => {
      const t = r.totals.find((x) => x.scope === scope && x.period === period);
      return t
        ? {
            clicks: Number(t.clicks),
            impressions: Number(t.impressions),
            position: t.position === null ? null : Number(t.position),
          }
        : ZERO;
    };
    return {
      site: toSite(r, active),
      clientName: r.client_name,
      window: r.data_until ? windowEnding(r.data_until, SEO_WINDOW_DAYS) : null,
      now: pick("all", "now"),
      before: pick("all", "before"),
      ai: r.totals.some((t) => t.scope === "ai") ? { now: pick("ai", "now"), before: pick("ai", "before") } : null,
    };
  });
}

/** Todos os sites que a pessoa pode ver, com os números do período. */
export async function listSeo(auth: AuthContext): Promise<SeoSummary[]> {
  assertCan(auth.role, "seo.view");
  const active = await activeConnections(auth.organizationId);
  return withTx(userCtx(auth.userId), (tx) => summaries(tx, auth, null, active));
}

export interface SeoDetail extends SeoSummary {
  /** Cliques por semana, da mais antiga para a mais nova; a última termina no último dia fechado. */
  weeks: Array<{ since: string; until: string; clicks: number; impressions: number }>;
  queries: SeoRow[];
  pages: SeoRow[];
  totalQueries: number;
  opportunities: Opportunity[];
  /** Parte dos cliques das buscas listadas que veio de quem já procurava pelo nome do cliente. */
  brandShare: number | null;
}

const WEEKS = 12;

type RowRecord = {
  kind: "query" | "page";
  value: string;
  clicks: number;
  impressions: number;
  position: number | null;
  prev_clicks: number;
  prev_impressions: number;
  prev_position: number | null;
  pages: SeoRow["pages"];
};
const num = (v: number | null) => (v === null ? null : Number(v));

/** Site de um cliente; nulo quando ele ainda não tem um. */
export async function getSeo(auth: AuthContext, clientId: string): Promise<SeoDetail | null> {
  assertCan(auth.role, "seo.view");
  const active = await activeConnections(auth.organizationId);
  return withTx(userCtx(auth.userId), async (tx) => {
    await requireClient(tx, auth, clientId);
    const summary = (await summaries(tx, auth, clientId, active))[0];
    if (!summary) return null;
    const records = await many<RowRecord>(
      tx,
      `SELECT kind, value, clicks::float8 AS clicks, impressions::float8 AS impressions, position::float8 AS position,
              prev_clicks::float8 AS prev_clicks, prev_impressions::float8 AS prev_impressions, prev_position::float8 AS prev_position, pages
       FROM seo_rows WHERE site_id = $1 ORDER BY clicks DESC, impressions DESC, value`,
      [summary.site.id],
    );
    const rows = (kind: RowRecord["kind"]) =>
      records
        .filter((r) => r.kind === kind)
        .map((r): SeoRow => ({
          value: r.value,
          clicks: r.clicks,
          impressions: r.impressions,
          position: num(r.position),
          prevClicks: r.prev_clicks,
          prevImpressions: r.prev_impressions,
          prevPosition: num(r.prev_position),
          pages: r.pages,
        }));
    const [queries, pages] = [rows("query"), rows("page")];
    const until = summary.site.dataUntil;
    const weekly = until
      ? await many<{ back: number; clicks: number; impressions: number }>(
          tx,
          `SELECT (($2::date - date) / 7)::int AS back, sum(clicks)::float8 AS clicks, sum(impressions)::float8 AS impressions
           FROM seo_daily WHERE site_id = $1 AND scope = 'all' AND date <= $2 AND date > $2::date - $3::int GROUP BY 1`,
          [summary.site.id, until, WEEKS * 7],
        )
      : [];
    const oldest = Math.max(-1, ...weekly.map((w) => w.back));
    const listed = queries.reduce((s, q) => s + q.clicks, 0);
    const brand = queries.filter((q) => isBrandQuery(q.value, summary.clientName)).reduce((s, q) => s + q.clicks, 0);
    return {
      ...summary,
      weeks: Array.from({ length: oldest + 1 }, (_, i) => {
        const back = oldest - i;
        const w = windowEnding(addDays(until!, -7 * back), 7);
        const found = weekly.find((x) => x.back === back);
        return { since: w.since, until: w.until, clicks: found?.clicks ?? 0, impressions: found?.impressions ?? 0 };
      }),
      totalQueries: queries.filter((q) => q.impressions > 0).length,
      queries,
      pages,
      opportunities: seoOpportunities(queries, pages, summary.clientName),
      brandShare: listed ? brand / listed : null,
    };
  });
}
