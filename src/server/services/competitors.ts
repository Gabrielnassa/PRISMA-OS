import { z } from "zod";
import { many, maybeOne, one, systemCtx, userCtx, withTx, type Queryable } from "../db";
import type { AuthContext } from "../auth/types";
import { assertCan } from "../authz/permissions";
import { env } from "../env";
import { AppError, ConflictError, NotFoundError, ValidationError } from "../errors";
import { agencyDiscovery, discoverProfile, normalizeHandle, type DiscoveryAccess } from "../integrations/instagram";
import { pace, type Pace, type PostNumbers } from "@/lib/competitors";
import { dateInTimeZone } from "@/lib/ads/dates";
import { AGENCY_TIME_ZONE } from "@/lib/schedule-time";
import { audit, userActor } from "./audit";
import { requireClient } from "./clients";
import { accountAccess } from "./social-accounts";

/**
 * Concorrentes de cada cliente. O que publicam vem da consulta oficial da Meta
 * a perfis comerciais (nada é raspado do site). Os anúncios são anotados pela
 * equipe: no Brasil, a Biblioteca de Anúncios só entrega por API os políticos.
 */

const RESYNC_HOURS = 24;
const PER_RUN = 20;
const KEEP_DAYS = 180;
const MAX_PER_CLIENT = 15;
const today = (now: Date) => dateInTimeZone(now, AGENCY_TIME_ZONE);

export interface CompetitorRow {
  id: string;
  clientId: string;
  clientName: string;
  name: string;
  instagram: string | null;
  followers: number | null;
  /** Diferença de seguidores desde a leitura mais antiga dos últimos 30 dias; nulo com menos de uma semana de leituras. */
  followersChange: number | null;
  pace: Pace | null;
  runningAds: number;
  syncedAt: string | null;
  syncError: string | null;
}

export interface CompetitorPost {
  externalId: string;
  kind: string;
  excerpt: string;
  permalink: string | null;
  postedAt: string;
  likes: number | null;
  comments: number;
}

export interface CompetitorAd {
  id: string;
  offer: string;
  url: string | null;
  seenOn: string;
  goneOn: string | null;
}

export interface CompetitorDetail extends CompetitorRow {
  website: string | null;
  notes: string;
  topPosts: CompetitorPost[];
  ads: CompetitorAd[];
}

type Row = {
  id: string;
  client_id: string;
  client_name: string;
  name: string;
  instagram: string | null;
  website: string | null;
  notes: string;
  followers: number | null;
  first_followers: number | null;
  posts: PostNumbers[];
  running_ads: number;
  synced_at: Date | null;
  sync_error: string | null;
};

const SELECT = `SELECT k.id, k.client_id, c.name AS client_name, k.name, k.instagram, k.website, k.notes, k.followers, k.synced_at, k.sync_error,
    (SELECT d.followers FROM competitor_days d WHERE d.competitor_id = k.id AND d.day > $2::date - 30 AND d.day <= $2::date - 7 ORDER BY d.day LIMIT 1) AS first_followers,
    (SELECT coalesce(jsonb_agg(jsonb_build_object('postedAt', p.posted_at, 'interactions', p.likes + p.comments)), '[]') FROM competitor_posts p
      WHERE p.competitor_id = k.id AND p.posted_at > $2::date - 32) AS posts,
    (SELECT count(*)::int FROM competitor_ads a WHERE a.competitor_id = k.id AND a.gone_on IS NULL) AS running_ads
  FROM competitors k JOIN clients c ON c.id = k.client_id
  WHERE k.organization_id = $1`;

const toRow = (r: Row, now: Date): CompetitorRow => ({
  id: r.id,
  clientId: r.client_id,
  clientName: r.client_name,
  name: r.name,
  instagram: r.instagram,
  followers: r.followers,
  followersChange: r.followers !== null && r.first_followers !== null ? r.followers - r.first_followers : null,
  // Sem nenhuma leitura boa, os números não aparecem como zero.
  pace: r.followers !== null || r.posts.length ? pace(r.posts, now) : null,
  runningAds: r.running_ads,
  syncedAt: r.synced_at?.toISOString() ?? null,
  syncError: r.sync_error,
});

export async function listCompetitors(
  auth: AuthContext,
  clientId?: string,
  now = new Date(),
): Promise<{ items: CompetitorRow[]; own: Pace | null }> {
  assertCan(auth.role, "competitors.view");
  return withTx(userCtx(auth.userId), async (tx) => {
    if (clientId) await requireClient(tx, auth, clientId);
    const rows = await many<Row>(
      tx,
      `${SELECT} AND ($3::uuid IS NULL OR k.client_id = $3) AND ($3::uuid IS NOT NULL OR c.status <> 'archived') ORDER BY c.name, k.name`,
      [auth.organizationId, today(now), clientId ?? null],
    );
    const own = clientId
      ? await maybeOne<{ posts: PostNumbers[] }>(
          tx,
          `SELECT (SELECT coalesce(jsonb_agg(jsonb_build_object('postedAt', p.posted_at, 'interactions', p.interactions)), '[]') FROM social_posts p
             WHERE p.social_account_id = a.id AND p.posted_at > $2::date - 32) AS posts
           FROM social_accounts a WHERE a.client_id = $1 AND a.network = 'instagram' AND a.history_synced_at IS NOT NULL`,
          [clientId, today(now)],
        )
      : null;
    return { items: rows.map((r) => toRow(r, now)), own: own ? pace(own.posts, now) : null };
  });
}

async function requireCompetitor(tx: Queryable, auth: AuthContext, id: string) {
  const row = z.string().uuid().safeParse(id).success
    ? await maybeOne<{ id: string; client_id: string; name: string; instagram: string | null }>(
        tx,
        "SELECT id, client_id, name, instagram FROM competitors WHERE id = $1 AND organization_id = $2 FOR UPDATE",
        [id, auth.organizationId],
      )
    : null;
  if (!row) throw new NotFoundError("Concorrente não encontrado.");
  return row;
}

export async function getCompetitor(auth: AuthContext, id: string, now = new Date()): Promise<CompetitorDetail> {
  assertCan(auth.role, "competitors.view");
  if (!z.string().uuid().safeParse(id).success) throw new NotFoundError("Concorrente não encontrado.");
  return withTx(userCtx(auth.userId), async (tx) => {
    const row = await maybeOne<Row>(tx, `${SELECT} AND k.id = $3`, [auth.organizationId, today(now), id]);
    if (!row) throw new NotFoundError("Concorrente não encontrado.");
    const posts = await many<{
      external_id: string;
      kind: string;
      excerpt: string;
      permalink: string | null;
      posted_at: Date;
      likes: number | null;
      comments: number;
    }>(
      tx,
      `SELECT external_id, kind, excerpt, permalink, posted_at, likes, comments FROM competitor_posts
       WHERE competitor_id = $1 AND posted_at > $2::timestamptz - interval '90 days' ORDER BY coalesce(likes, 0) + comments DESC, posted_at DESC LIMIT 10`,
      [id, now.toISOString()],
    );
    const ads = await many<{ id: string; offer: string; url: string | null; seen_on: string; gone_on: string | null }>(
      tx,
      `SELECT id, offer, url, seen_on::text AS seen_on, gone_on::text AS gone_on FROM competitor_ads
       WHERE competitor_id = $1 ORDER BY gone_on IS NOT NULL, seen_on DESC, created_at DESC LIMIT 100`,
      [id],
    );
    return {
      ...toRow(row, now),
      website: row.website,
      notes: row.notes,
      topPosts: posts.map((p) => ({
        externalId: p.external_id,
        kind: p.kind,
        excerpt: p.excerpt,
        permalink: p.permalink,
        postedAt: p.posted_at.toISOString(),
        likes: p.likes,
        comments: p.comments,
      })),
      ads: ads.map((a) => ({ id: a.id, offer: a.offer, url: a.url, seenOn: a.seen_on, goneOn: a.gone_on })),
    };
  });
}

const optionalUrl = (max: number) =>
  z
    .string()
    .trim()
    .max(max, "Link longo demais.")
    .refine((v) => !v || (/^https?:\/\//i.test(v) && URL.canParse(v)), "Use um link completo, com https://.")
    .transform((v) => v || null)
    .default("");

const CompetitorSchema = z.object({
  name: z.string().trim().min(1, "Informe o nome.").max(120, "Use até 120 caracteres."),
  instagram: z
    .string()
    .trim()
    .transform((v) => (v ? normalizeHandle(v) : null))
    .default(""),
  website: optionalUrl(500),
  notes: z.string().trim().max(2000, "Use até 2.000 caracteres.").default(""),
});
export type CompetitorInput = z.input<typeof CompetitorSchema>;

const AdSchema = z.object({
  offer: z.string().trim().min(1, "Descreva o que o anúncio oferece.").max(500, "Use até 500 caracteres."),
  url: optionalUrl(2000),
  seenOn: z
    .string()
    .refine(
      (v) => /^20\d{2}-\d{2}-\d{2}$/.test(v) && new Date(`${v}T12:00:00Z`).toISOString().startsWith(v),
      "Data inválida.",
    ),
});

function parse<S extends z.ZodType>(schema: S, input: unknown): z.output<S> {
  const p = schema.safeParse(input);
  if (p.success) return p.data;
  const fieldErrors: Record<string, string> = {};
  for (const i of p.error.issues) fieldErrors[String(i.path[0])] ??= i.message;
  throw new ValidationError(p.error.issues[0]!.message, fieldErrors);
}

async function assertHandleFree(tx: Queryable, clientId: string, instagram: string | null, id: string | null) {
  if (!instagram) return;
  const same = await maybeOne<{ name: string }>(
    tx,
    "SELECT name FROM competitors WHERE client_id = $1 AND instagram = $2 AND id IS DISTINCT FROM $3",
    [clientId, instagram, id],
  );
  if (same) throw new ConflictError(`@${instagram} já está cadastrado para este cliente, em ${same.name}.`);
}

export async function createCompetitor(
  auth: AuthContext,
  clientId: string,
  raw: CompetitorInput,
): Promise<{ id: string }> {
  assertCan(auth.role, "competitors.manage");
  const c = parse(CompetitorSchema, raw);
  return withTx(userCtx(auth.userId), async (tx) => {
    await requireClient(tx, auth, clientId);
    const { n } = await one<{ n: number }>(tx, "SELECT count(*)::int AS n FROM competitors WHERE client_id = $1", [
      clientId,
    ]);
    if (n >= MAX_PER_CLIENT) throw new ValidationError(`São até ${MAX_PER_CLIENT} concorrentes por cliente.`);
    await assertHandleFree(tx, clientId, c.instagram, null);
    const row = await one<{ id: string }>(
      tx,
      `INSERT INTO competitors (organization_id, client_id, name, instagram, website, notes, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
      [auth.organizationId, clientId, c.name, c.instagram, c.website, c.notes, auth.userId],
    );
    await audit(tx, userActor(auth), {
      organizationId: auth.organizationId,
      clientId,
      action: "competitor.created",
      entityType: "competitor",
      entityId: row.id,
      metadata: { name: c.name },
    });
    return row;
  });
}

export async function updateCompetitor(auth: AuthContext, id: string, raw: CompetitorInput): Promise<void> {
  assertCan(auth.role, "competitors.manage");
  const c = parse(CompetitorSchema, raw);
  await withTx(userCtx(auth.userId), async (tx) => {
    const old = await requireCompetitor(tx, auth, id);
    await assertHandleFree(tx, old.client_id, c.instagram, id);
    await tx.query("UPDATE competitors SET name = $2, instagram = $3, website = $4, notes = $5 WHERE id = $1", [
      id,
      c.name,
      c.instagram,
      c.website,
      c.notes,
    ]);
    // Outro @ é outro perfil: os números do antigo não valem para ele.
    if (old.instagram !== c.instagram) {
      await tx.query("DELETE FROM competitor_posts WHERE competitor_id = $1", [id]);
      await tx.query("DELETE FROM competitor_days WHERE competitor_id = $1", [id]);
      await tx.query("UPDATE competitors SET followers = NULL, synced_at = NULL, sync_error = NULL WHERE id = $1", [
        id,
      ]);
    }
    await audit(tx, userActor(auth), {
      organizationId: auth.organizationId,
      clientId: old.client_id,
      action: "competitor.updated",
      entityType: "competitor",
      entityId: id,
      metadata: { name: c.name },
    });
  });
}

export async function deleteCompetitor(auth: AuthContext, id: string): Promise<void> {
  assertCan(auth.role, "competitors.manage");
  await withTx(userCtx(auth.userId), async (tx) => {
    const old = await requireCompetitor(tx, auth, id);
    await tx.query("DELETE FROM competitors WHERE id = $1", [id]);
    await audit(tx, userActor(auth), {
      organizationId: auth.organizationId,
      clientId: old.client_id,
      action: "competitor.deleted",
      entityType: "competitor",
      entityId: id,
      metadata: { name: old.name },
    });
  });
}

export async function addCompetitorAd(
  auth: AuthContext,
  competitorId: string,
  raw: z.input<typeof AdSchema>,
  now = new Date(),
): Promise<void> {
  assertCan(auth.role, "competitors.manage");
  const a = parse(AdSchema, raw);
  if (a.seenOn > today(now))
    throw new ValidationError("A data não pode ser no futuro.", { seenOn: "Use hoje ou antes." });
  await withTx(userCtx(auth.userId), async (tx) => {
    const k = await requireCompetitor(tx, auth, competitorId);
    const row = await one<{ id: string }>(
      tx,
      "INSERT INTO competitor_ads (competitor_id, organization_id, client_id, offer, url, seen_on, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id",
      [competitorId, auth.organizationId, k.client_id, a.offer, a.url, a.seenOn, auth.userId],
    );
    await audit(tx, userActor(auth), {
      organizationId: auth.organizationId,
      clientId: k.client_id,
      action: "competitor.ad_added",
      entityType: "competitor_ad",
      entityId: row.id,
      metadata: { name: k.name },
    });
  });
}

/** O anúncio saiu do ar (fica no histórico) ou foi anotado por engano (some). */
export async function closeCompetitorAd(
  auth: AuthContext,
  adId: string,
  op: "saiu" | "remover",
  now = new Date(),
): Promise<void> {
  assertCan(auth.role, "competitors.manage");
  if (!z.string().uuid().safeParse(adId).success) throw new NotFoundError("Anúncio não encontrado.");
  await withTx(userCtx(auth.userId), async (tx) => {
    const row = await maybeOne<{ client_id: string; name: string }>(
      tx,
      op === "saiu"
        ? `UPDATE competitor_ads a SET gone_on = $3 FROM competitors k WHERE k.id = a.competitor_id AND a.id = $1 AND a.organization_id = $2 AND a.gone_on IS NULL RETURNING a.client_id, k.name`
        : `DELETE FROM competitor_ads a USING competitors k WHERE k.id = a.competitor_id AND a.id = $1 AND a.organization_id = $2 RETURNING a.client_id, k.name`,
      op === "saiu" ? [adId, auth.organizationId, today(now)] : [adId, auth.organizationId],
    );
    if (!row) throw new NotFoundError("Anúncio não encontrado.");
    await audit(tx, userActor(auth), {
      organizationId: auth.organizationId,
      clientId: row.client_id,
      action: op === "saiu" ? "competitor.ad_gone" : "competitor.ad_removed",
      entityType: "competitor_ad",
      entityId: adId,
      metadata: { name: row.name },
    });
  });
}

// ---------------------------------------------------------------------------
// Leitura do Instagram
// ---------------------------------------------------------------------------

const NO_ACCESS =
  "Para ler os números, conecte o Instagram do cliente na aba Redes. A consulta da Meta precisa de uma conta comercial.";

/** A conta do cliente faz a consulta; sem ela, a conta da agência configurada no servidor. */
async function discoveryFor(tx: Queryable, clientId: string): Promise<DiscoveryAccess | null> {
  const account = await maybeOne<{ id: string }>(
    tx,
    "SELECT id FROM social_accounts WHERE client_id = $1 AND network = 'instagram' AND status = 'active'",
    [clientId],
  );
  if (!account) return agencyDiscovery();
  const a = await accountAccess(tx, account.id);
  return { igUserId: a.externalId, token: a.token, version: env().META_GRAPH_VERSION };
}

/** Lê um perfil e guarda os números. Uma falha fica registrada e não apaga o que já havia. */
export async function syncCompetitor(id: string, now = new Date()): Promise<{ error: string | null }> {
  let error: string | null = null;
  let read: Awaited<ReturnType<typeof discoverProfile>> | null = null;
  let handle: string | null = null;
  try {
    const target = await withTx(systemCtx("competitors.sync"), async (tx) => {
      const k = await maybeOne<{ client_id: string; instagram: string | null }>(
        tx,
        "SELECT client_id, instagram FROM competitors WHERE id = $1",
        [id],
      );
      return k?.instagram ? { handle: k.instagram, access: await discoveryFor(tx, k.client_id) } : null;
    });
    if (!target) return { error: null };
    handle = target.handle;
    if (target.access) read = await discoverProfile(target.access, target.handle);
    else error = NO_ACCESS;
  } catch (err) {
    if (!(err instanceof AppError)) throw err;
    error = err.message;
  }
  await withTx(systemCtx("competitors.sync"), async (tx) => {
    // O @ pode ter mudado durante a leitura: aí esta resposta é de outro perfil.
    const k = await maybeOne(tx, "SELECT 1 FROM competitors WHERE id = $1 AND instagram = $2 FOR UPDATE", [id, handle]);
    if (!k) return;
    if (read) {
      await tx.query(
        `INSERT INTO competitor_posts (competitor_id, organization_id, client_id, external_id, kind, excerpt, permalink, posted_at, likes, comments)
         SELECT k.id, k.organization_id, k.client_id, p."externalId", p.kind, p.excerpt, p.permalink, p."postedAt", p.likes, p.comments
         FROM competitors k, jsonb_to_recordset($2::jsonb) AS p("externalId" text, kind text, excerpt text, permalink text, "postedAt" timestamptz, likes int, comments int)
         WHERE k.id = $1 AND p."postedAt" > $3::timestamptz - make_interval(days => $4)
         ON CONFLICT (competitor_id, external_id) DO UPDATE
           SET likes = EXCLUDED.likes, comments = EXCLUDED.comments, excerpt = EXCLUDED.excerpt, permalink = EXCLUDED.permalink, updated_at = now()`,
        [id, JSON.stringify(read.posts), now.toISOString(), KEEP_DAYS],
      );
      if (read.followers !== null)
        await tx.query(
          `INSERT INTO competitor_days (competitor_id, organization_id, client_id, day, followers)
           SELECT id, organization_id, client_id, $2, $3 FROM competitors WHERE id = $1
           ON CONFLICT (competitor_id, day) DO UPDATE SET followers = EXCLUDED.followers`,
          [id, today(now), read.followers],
        );
      const old = [id, now.toISOString(), KEEP_DAYS];
      await tx.query(
        "DELETE FROM competitor_posts WHERE competitor_id = $1 AND posted_at < $2::timestamptz - make_interval(days => $3)",
        old,
      );
      await tx.query(
        "DELETE FROM competitor_days WHERE competitor_id = $1 AND day < $2::timestamptz - make_interval(days => $3)",
        old,
      );
    }
    await tx.query(
      "UPDATE competitors SET followers = coalesce($2, followers), synced_at = $3, sync_error = $4 WHERE id = $1",
      [id, read?.followers ?? null, now.toISOString(), error?.slice(0, 1000) ?? null],
    );
  });
  return { error };
}

/** Leitura pedida por uma pessoa. */
export async function refreshCompetitor(auth: AuthContext, id: string): Promise<void> {
  assertCan(auth.role, "competitors.manage");
  await withTx(userCtx(auth.userId), async (tx) => {
    const k = await requireCompetitor(tx, auth, id);
    if (!k.instagram) throw new ValidationError("Informe o @ do Instagram antes de ler os números.");
    const recent = await maybeOne(
      tx,
      "SELECT 1 FROM competitors WHERE id = $1 AND sync_error IS NULL AND synced_at > now() - interval '5 minutes'",
      [id],
    );
    if (recent) throw new ValidationError("Os números acabaram de ser lidos.");
  });
  const { error } = await syncCompetitor(id);
  if (error) throw new ValidationError(error);
}

/** De hora em hora: perfis ainda não lidos ou lidos há mais de um dia. */
export async function syncDueCompetitors(now = new Date()): Promise<Record<string, unknown>> {
  const due = await withTx(systemCtx("competitors.due"), (tx) =>
    many<{ id: string }>(
      tx,
      `SELECT k.id FROM competitors k JOIN clients c ON c.id = k.client_id AND c.status = 'active'
       WHERE k.instagram IS NOT NULL AND (k.synced_at IS NULL OR k.synced_at < $1::timestamptz - make_interval(hours => $2))
       ORDER BY k.synced_at NULLS FIRST LIMIT $3`,
      [now.toISOString(), RESYNC_HOURS, PER_RUN],
    ),
  );
  let failed = 0;
  for (const { id } of due) if ((await syncCompetitor(id, now)).error) failed++;
  return { read: due.length - failed, failed };
}
