import { z } from "zod";
import { many, one, systemCtx, userCtx, withTx } from "../db";
import type { AuthContext } from "../auth/types";
import { assertCan } from "../authz/permissions";
import { AppError, IntegrationError, ValidationError } from "../errors";
import { env } from "../env";
import { facebookHistory, instagramHistory, type HistoryPost } from "../integrations/social/meta";
import { requireClient } from "./clients";
import { compatibility, needsPublicUrl, publicUrlProblem, schedulePublications } from "./publications";
import { accountAccess, markNeedsReconnect, NETWORK_LABELS, type Network } from "./social-accounts";
import {
  bestHourOn,
  bestTimes,
  HISTORY_DAYS,
  localDay,
  slotReason,
  upcoming,
  type BestTimes,
  type Suggestion,
} from "@/lib/best-time";
import type { ContentDocument, ContentFormat } from "@/lib/content/document";

/**
 * Melhor horário por cliente e agendamento das peças aprovadas nesses
 * horários. As contas ficam em `lib/best-time`; aqui estão a leitura do
 * histórico (uma vez por dia, só leitura na rede) e o agendamento, que sempre
 * parte de uma pessoa.
 */

/** Redes cujo histórico completo é lido. Nas outras valem as publicações feitas pelo PRISMA. */
const READABLE: Network[] = ["instagram", "facebook"];
const RESYNC_HOURS = 24;
const ACCOUNTS_PER_RUN = 10;

async function readPosts(accountId: string): Promise<HistoryPost[]> {
  const a = await withTx(systemCtx("social.history"), (tx) => accountAccess(tx, accountId));
  const since = new Date(Date.now() - HISTORY_DAYS * 86_400_000);
  const o = { token: a.token, version: env().META_GRAPH_VERSION, since };
  if (a.network === "instagram") return instagramHistory({ ...o, igId: a.externalId });
  if (a.network === "facebook") return facebookHistory({ ...o, pageId: a.externalId });
  return [];
}

/** Lê os posts do perfil e guarda os números. Uma falha fica registrada na conta. */
export async function syncPostHistory(accountId: string): Promise<{ posts: number; error: string | null }> {
  let posts: HistoryPost[] = [];
  let error: string | null = null;
  try {
    posts = await readPosts(accountId);
  } catch (err) {
    if (!(err instanceof AppError)) throw err;
    error = err.message;
    if (err instanceof IntegrationError && err.code === "token_invalid")
      await markNeedsReconnect(accountId, err.message);
  }
  await withTx(systemCtx("social.history"), async (tx) => {
    if (posts.length)
      await tx.query(
        `INSERT INTO social_posts (organization_id, client_id, social_account_id, external_id, kind, excerpt, permalink, posted_at, interactions)
         SELECT a.organization_id, a.client_id, a.id, p."externalId", p.kind, p.excerpt, p.permalink, p."postedAt", p.interactions
         FROM social_accounts a, jsonb_to_recordset($2::jsonb) AS p("externalId" text, kind text, excerpt text, permalink text, "postedAt" timestamptz, interactions int)
         WHERE a.id = $1
         ON CONFLICT (social_account_id, external_id) DO UPDATE
           SET interactions = EXCLUDED.interactions, excerpt = EXCLUDED.excerpt, permalink = EXCLUDED.permalink, updated_at = now()`,
        [accountId, JSON.stringify(posts)],
      );
    await tx.query(
      "DELETE FROM social_posts WHERE social_account_id = $1 AND posted_at < now() - make_interval(days => $2)",
      [accountId, HISTORY_DAYS],
    );
    await tx.query("UPDATE social_accounts SET history_synced_at = now(), history_error = $2 WHERE id = $1", [
      accountId,
      error?.slice(0, 1000) ?? null,
    ]);
  });
  return { posts: posts.length, error };
}

/** Tarefa de hora em hora: contas ainda não lidas ou lidas há mais de um dia. */
export async function syncDuePostHistory(now: Date): Promise<Record<string, unknown>> {
  const due = await withTx(systemCtx("social.history"), (tx) =>
    many<{ id: string }>(
      tx,
      `SELECT a.id FROM social_accounts a JOIN clients c ON c.id = a.client_id
       WHERE a.status = 'active' AND c.status = 'active' AND a.network = ANY($1)
         AND (a.history_synced_at IS NULL OR a.history_synced_at < $2::timestamptz - make_interval(hours => $3))
       ORDER BY a.history_synced_at NULLS FIRST LIMIT $4`,
      [READABLE, now.toISOString(), RESYNC_HOURS, ACCOUNTS_PER_RUN],
    ),
  );
  let posts = 0;
  let failed = 0;
  for (const { id } of due) {
    const r = await syncPostHistory(id);
    posts += r.posts;
    if (r.error) failed++;
  }
  return { accounts: due.length, posts, failed };
}

/** Atualização pedida por uma pessoa, para todas as contas do cliente. */
export async function refreshPostHistory(auth: AuthContext, clientId: string): Promise<{ posts: number }> {
  assertCan(auth.role, "social.publish");
  const accounts = await withTx(userCtx(auth.userId), async (tx) => {
    await requireClient(tx, auth, clientId);
    return many<{ id: string; recent: boolean }>(
      tx,
      `SELECT id, coalesce(history_synced_at > now() - interval '5 minutes' AND history_error IS NULL, false) AS recent
       FROM social_accounts WHERE client_id = $1 AND network = ANY($2) AND status = 'active'`,
      [clientId, READABLE],
    );
  });
  if (!accounts.length) throw new ValidationError("Conecte o Instagram ou o Facebook do cliente na aba Redes.");
  if (accounts.every((a) => a.recent)) throw new ValidationError("O histórico acabou de ser atualizado.");
  let posts = 0;
  const errors: string[] = [];
  for (const a of accounts) {
    const r = await syncPostHistory(a.id);
    posts += r.posts;
    if (r.error) errors.push(r.error);
  }
  if (errors.length) throw new ValidationError([...new Set(errors)].join(" "));
  return { posts };
}

export interface NetworkBestTimes extends BestTimes {
  accountId: string | null;
  networkLabel: string;
  syncedAt: string | null;
  error: string | null;
}

/** Melhores horários de cada rede ligada; sem nenhuma, o ponto de partida do Instagram. */
export async function clientBestTimes(
  auth: AuthContext,
  clientId: string,
  now = new Date(),
): Promise<NetworkBestTimes[]> {
  const { accounts, posts } = await withTx(userCtx(auth.userId), async (tx) => {
    await requireClient(tx, auth, clientId);
    const accounts = await many<{
      id: string;
      network: Network;
      history_synced_at: Date | null;
      history_error: string | null;
    }>(
      tx,
      `SELECT id, network, history_synced_at, history_error FROM social_accounts WHERE client_id = $1
       ORDER BY array_position(ARRAY['instagram','facebook','tiktok','youtube'], network)`,
      [clientId],
    );
    // Sem o histórico lido da rede, valem as publicações do PRISMA que já têm números.
    const posts = await many<{ account: string; at: Date; interactions: number }>(
      tx,
      `SELECT social_account_id AS account, posted_at AS at, interactions FROM social_posts WHERE client_id = $1
       UNION ALL
       SELECT p.social_account_id, p.published_at,
              (coalesce((p.metrics->>'likes')::numeric, 0) + coalesce((p.metrics->>'comments')::numeric, 0)
               + coalesce((p.metrics->>'shares')::numeric, 0) + coalesce((p.metrics->>'saves')::numeric, 0))::int
       FROM publications p
       WHERE p.client_id = $1 AND p.status = 'published' AND p.metrics IS NOT NULL AND p.kind <> 'story' AND p.social_account_id IS NOT NULL
         AND NOT EXISTS (SELECT 1 FROM social_posts s WHERE s.social_account_id = p.social_account_id)`,
      [clientId],
    );
    return { accounts, posts };
  });
  if (!accounts.length)
    return [
      {
        ...bestTimes("instagram", [], now),
        accountId: null,
        networkLabel: NETWORK_LABELS.instagram,
        syncedAt: null,
        error: null,
      },
    ];
  return accounts.map((a) => ({
    ...bestTimes(
      a.network,
      posts.filter((p) => p.account === a.id).map((p) => ({ at: p.at.toISOString(), interactions: p.interactions })),
      now,
    ),
    accountId: a.id,
    networkLabel: NETWORK_LABELS[a.network],
    syncedAt: a.history_synced_at?.toISOString() ?? null,
    error: a.history_error,
  }));
}

/** Horários já ocupados por rede (feed e stories contam separado). */
async function takenSlots(auth: AuthContext, clientId: string, network: Network, story: boolean): Promise<string[]> {
  const rows = await withTx(userCtx(auth.userId), (tx) =>
    many<{ at: Date }>(
      tx,
      `SELECT coalesce(published_at, scheduled_at) AS at FROM publications
       WHERE client_id = $1 AND network = $2 AND (kind = 'story') = $3 AND status IN ('scheduled', 'publishing', 'published')
         AND coalesce(published_at, scheduled_at) > now() - interval '1 day'`,
      [clientId, network, story],
    ),
  );
  return rows.map((r) => r.at.toISOString());
}

const at = (day: string, hour: number) => new Date(`${day}T${String(hour).padStart(2, "0")}:00:00-03:00`);

export interface TimeSuggestion {
  at: string;
  reason: string;
  source: "historico" | "estudo" | "pauta";
}

const toSuggestion = (s: Suggestion, t: BestTimes): TimeSuggestion => ({
  at: s.at,
  reason: slotReason(s.slot, t.study),
  source: s.slot.source,
});

/** Data da pauta com a melhor hora daquele dia, se o dia estiver livre e no futuro. */
function onPlannedDay(t: BestTimes, day: string | null, taken: string[], now: Date): TimeSuggestion | null {
  if (!day || taken.some((x) => localDay(x) === day)) return null;
  const { hour, source } = bestHourOn(t, day);
  const when = at(day, hour);
  if (when.getTime() < now.getTime() + 30 * 60_000) return null;
  return {
    at: when.toISOString(),
    reason: `Data da pauta, na melhor hora do dia ${source === "historico" ? "para o perfil" : `segundo o estudo da ${t.study.name}`}`,
    source: "pauta",
  };
}

/** Sugestões para uma peça ou um vídeo: a data da pauta (se houver) e os próximos melhores horários. */
export async function suggestTimes(
  auth: AuthContext,
  o: { clientId: string; network: Network; story?: boolean; dueDate?: string | null; count?: number },
  now = new Date(),
): Promise<TimeSuggestion[]> {
  const all = await clientBestTimes(auth, o.clientId, now);
  const t = all.find((x) => x.network === o.network) ?? all[0]!;
  const taken = await takenSlots(auth, o.clientId, o.network, o.story ?? false);
  const planned = onPlannedDay(t, o.dueDate ?? null, taken, now);
  const next = upcoming(t.slots, { now, taken, count: o.count ?? 3 }).map((s) => toSuggestion(s, t));
  return planned ? [planned, ...next.filter((s) => s.at !== planned.at)].slice(0, o.count ?? 3) : next;
}

// ---------------------------------------------------------------------------
// Agendar as peças aprovadas de uma vez
// ---------------------------------------------------------------------------

export interface PlannedPiece {
  contentId: string;
  title: string;
  format: ContentFormat;
  dueDate: string | null;
  caption: string;
  /** Contas em que a peça pode sair. */
  accounts: Array<{ id: string; label: string }>;
  /** Motivo de não poder ser agendada por aqui. */
  blocked: string | null;
  suggestion: TimeSuggestion | null;
}

export const captionOf = (d: Pick<ContentDocument, "caption" | "hashtags">) =>
  [d.caption, d.hashtags.join(" ")].filter(Boolean).join("\n\n");

/** Peças aprovadas e ainda sem publicação, cada uma com o horário sugerido. */
export async function schedulePlan(auth: AuthContext, clientId: string, now = new Date()): Promise<PlannedPiece[]> {
  assertCan(auth.role, "social.publish");
  const { rows, accounts } = await withTx(userCtx(auth.userId), async (tx) => {
    await requireClient(tx, auth, clientId);
    return {
      rows: await many<{
        id: string;
        title: string;
        format: ContentFormat;
        due: string | null;
        document: ContentDocument;
      }>(
        tx,
        `SELECT ci.id, ci.title, ci.format, ci.due_date::text AS due, v.document
         FROM content_items ci JOIN content_versions v ON v.id = ci.approved_version_id
         WHERE ci.client_id = $1 AND ci.organization_id = $2 AND ci.status = 'approved'
           AND NOT EXISTS (SELECT 1 FROM publications p WHERE p.content_item_id = ci.id AND p.status IN ('scheduled', 'publishing', 'published'))
         ORDER BY ci.due_date NULLS LAST, ci.created_at LIMIT 40`,
        [clientId, auth.organizationId],
      ),
      // TikTok e YouTube pedem escolhas próprias em cada post: ficam na tela da peça.
      accounts: await many<{ id: string; network: Network; username: string | null; display_name: string }>(
        tx,
        "SELECT id, network, username, display_name FROM social_accounts WHERE client_id = $1 AND status = 'active' AND network = ANY($2) ORDER BY network DESC",
        [clientId, READABLE],
      ),
    };
  });
  const main = accounts[0]?.network ?? "instagram";
  const all = await clientBestTimes(auth, clientId, now);
  const t = all.find((x) => x.network === main) ?? all[0]!;
  const taken = {
    feed: await takenSlots(auth, clientId, main, false),
    story: await takenSlots(auth, clientId, main, true),
  };
  const urlProblem = publicUrlProblem();
  const pieces = rows.map((r): PlannedPiece => {
    const kind =
      r.format === "story" ? "story" : r.format === "carousel" && r.document.slides.length > 1 ? "carousel" : "image";
    const problems: string[] = [];
    const fit = accounts.filter((a) => {
      const p =
        compatibility(a.network, kind, r.document.aspect) ?? (needsPublicUrl(a.network, kind) ? urlProblem : null);
      if (p) problems.push(p);
      return !p;
    });
    const caption = captionOf(r.document);
    return {
      contentId: r.id,
      title: r.title,
      format: r.format,
      dueDate: r.due,
      caption,
      accounts: fit.map((a) => ({
        id: a.id,
        label: `${NETWORK_LABELS[a.network]} ${a.username ? `@${a.username.replace(/^@/, "")}` : a.display_name}`,
      })),
      blocked: !accounts.length
        ? "Conecte o Instagram ou o Facebook do cliente."
        : !fit.length
          ? (problems[0] ?? "Nenhuma conta aceita esta peça.")
          : caption.length > 2200
            ? "A legenda passa de 2.200 caracteres."
            : null,
      suggestion: null,
    };
  });
  const waiting: Record<"feed" | "story", PlannedPiece[]> = { feed: [], story: [] };
  for (const p of pieces) {
    const lane = p.format === "story" ? "story" : "feed";
    p.suggestion = onPlannedDay(t, p.dueDate, taken[lane], now);
    if (p.suggestion) taken[lane].push(p.suggestion.at);
    else waiting[lane].push(p);
  }
  for (const lane of ["feed", "story"] as const)
    upcoming(t.slots, { now, taken: taken[lane], count: waiting[lane].length, days: 90 }).forEach((s, i) => {
      waiting[lane][i]!.suggestion = toSuggestion(s, t);
    });
  return pieces;
}

const PlanSchema = z
  .array(z.object({ contentId: z.string().uuid(), when: z.string().min(3) }))
  .min(1, "Escolha pelo menos uma peça.")
  .max(40);

/** Agenda as peças escolhidas. Cada uma é independente: o que falhar volta com o motivo. */
export async function scheduleApproved(
  auth: AuthContext,
  clientId: string,
  raw: z.input<typeof PlanSchema>,
): Promise<{ scheduled: number; problems: string[] }> {
  const parsed = PlanSchema.safeParse(raw);
  if (!parsed.success) throw new ValidationError(parsed.error.issues[0]!.message);
  const plan = new Map((await schedulePlan(auth, clientId)).map((p) => [p.contentId, p]));
  let scheduled = 0;
  const problems: string[] = [];
  for (const { contentId, when } of parsed.data) {
    const piece = plan.get(contentId);
    if (!piece) {
      problems.push("Uma das peças já foi agendada ou deixou de estar aprovada.");
      continue;
    }
    try {
      if (piece.blocked) throw new ValidationError(piece.blocked);
      if (when === "now") throw new ValidationError("Escolha uma data.");
      await schedulePublications(auth, {
        contentId,
        accountIds: piece.accounts.map((a) => a.id),
        when,
        caption: piece.caption,
      });
      scheduled++;
    } catch (err) {
      if (!(err instanceof AppError)) throw err;
      problems.push(`${piece.title}: ${err.message}`);
    }
  }
  return { scheduled, problems };
}

/** Quantas peças aprovadas de cada cliente esperam uma data (para os avisos). */
export async function countUnscheduled(auth: AuthContext, clientId: string): Promise<number> {
  return withTx(userCtx(auth.userId), async (tx) => {
    const r = await one<{ n: number }>(
      tx,
      `SELECT count(*)::int AS n FROM content_items ci WHERE ci.client_id = $1 AND ci.organization_id = $2 AND ci.status = 'approved'
         AND NOT EXISTS (SELECT 1 FROM publications p WHERE p.content_item_id = ci.id AND p.status IN ('scheduled', 'publishing', 'published'))`,
      [clientId, auth.organizationId],
    );
    return r.n;
  });
}
