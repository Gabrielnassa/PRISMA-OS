import { many, systemCtx, userCtx, withTx, type Queryable } from "../db";
import type { AuthContext } from "../auth/types";
import { AppError, IntegrationError } from "../errors";
import { env } from "../env";
import { dateInTimeZone } from "@/lib/ads/dates";
import { AGENCY_TIME_ZONE } from "@/lib/schedule-time";
import { metaFollowers } from "../integrations/social/meta";
import { youtubeChannel } from "../integrations/social/youtube";
import { requireClient } from "./clients";
import { accountAccess, markNeedsReconnect, type Network } from "./social-accounts";

/**
 * Seguidores dos perfis ligados, lidos uma vez por dia nas APIs oficiais. O
 * TikTok fica de fora: o acesso pedido no login não inclui esse número.
 */
const READABLE: Network[] = ["instagram", "facebook", "youtube"];
const ACCOUNTS_PER_RUN = 20;

export interface FollowerGrowth {
  network: Network;
  label: string;
  followers: number;
  /** Último dia lido no mês. */
  until: string;
  /** Nulo com menos de uma semana de leituras para comparar. */
  change: number | null;
  /** Primeiro dia da comparação. */
  since: string | null;
}

async function readFollowers(accountId: string): Promise<{ followers: number | null; label: string }> {
  const a = await withTx(systemCtx("social.followers"), (tx) => accountAccess(tx, accountId));
  const followers =
    a.network === "youtube"
      ? (await youtubeChannel(a.token)).subscribers
      : await metaFollowers({ id: a.externalId, token: a.token, version: env().META_GRAPH_VERSION });
  return { followers, label: a.label };
}

/** Tarefa de hora em hora: contas sem leitura nas últimas 24 horas. */
export async function syncFollowers(now = new Date()): Promise<Record<string, unknown>> {
  const due = await withTx(systemCtx("social.followers"), (tx) =>
    many<{ id: string }>(
      tx,
      `SELECT a.id FROM social_accounts a JOIN clients c ON c.id = a.client_id
       WHERE a.status = 'active' AND c.status = 'active' AND a.network = ANY($1)
         AND (a.followers_checked_at IS NULL OR a.followers_checked_at < $2::timestamptz - interval '24 hours')
       ORDER BY a.followers_checked_at NULLS FIRST LIMIT $3`,
      [READABLE, now.toISOString(), ACCOUNTS_PER_RUN],
    ),
  );
  let failed = 0;
  for (const { id } of due) {
    let read: { followers: number | null; label: string } | null = null;
    try {
      read = await readFollowers(id);
    } catch (err) {
      if (!(err instanceof AppError)) throw err;
      failed++;
      if (err instanceof IntegrationError && err.code === "token_invalid") await markNeedsReconnect(id, err.message);
    }
    await withTx(systemCtx("social.followers"), async (tx) => {
      await tx.query("UPDATE social_accounts SET followers_checked_at = $2 WHERE id = $1", [id, now.toISOString()]);
      if (read && read.followers !== null)
        await tx.query(
          `INSERT INTO follower_days (organization_id, client_id, network, external_id, day, label, followers)
           SELECT organization_id, client_id, network, external_id, $2, $3, $4 FROM social_accounts WHERE id = $1
           ON CONFLICT (client_id, network, external_id, day) DO UPDATE SET followers = EXCLUDED.followers, label = EXCLUDED.label`,
          [id, dateInTimeZone(now, AGENCY_TIME_ZONE), read.label.slice(0, 300), read.followers],
        );
    });
  }
  return { accounts: due.length, failed };
}

/**
 * Crescimento entre o começo do período (`from`) e antes de `to`. Compara com
 * a leitura mais próxima do começo: a última antes dele ou, sem ela, a primeira do período.
 */
export async function followerGrowth(
  tx: Queryable,
  clientId: string,
  from: string,
  to: string,
): Promise<FollowerGrowth[]> {
  const rows = await many<{
    network: Network;
    label: string;
    followers: number;
    until: string;
    before: number | null;
    since: string | null;
  }>(
    tx,
    `SELECT l.network, l.label, l.followers, l.day::text AS until, b.followers AS before, b.day::text AS since
     FROM (SELECT DISTINCT ON (network, external_id) * FROM follower_days
           WHERE client_id = $1 AND day >= $2::date AND day < $3::date ORDER BY network, external_id, day DESC) l
     LEFT JOIN LATERAL (
       SELECT d.day, d.followers FROM follower_days d
       WHERE d.client_id = $1 AND d.network = l.network AND d.external_id = l.external_id
         AND d.day >= $2::date - 7 AND d.day <= l.day - 7
       ORDER BY d.day > $2::date, CASE WHEN d.day > $2::date THEN d.day - $2::date ELSE $2::date - d.day END LIMIT 1) b ON true
     ORDER BY array_position(ARRAY['instagram','facebook','tiktok','youtube'], l.network), l.label`,
    [clientId, from, to],
  );
  return rows.map((r) => ({
    network: r.network,
    label: r.label,
    followers: r.followers,
    until: r.until,
    change: r.before === null ? null : r.followers - r.before,
    since: r.since,
  }));
}

/** Últimos 30 dias, para a aba Redes do cliente. */
export async function recentFollowers(
  auth: AuthContext,
  clientId: string,
  now = new Date(),
): Promise<FollowerGrowth[]> {
  const day = (d: number) => dateInTimeZone(new Date(now.getTime() + d * 86_400_000), AGENCY_TIME_ZONE);
  return withTx(userCtx(auth.userId), async (tx) => {
    await requireClient(tx, auth, clientId);
    return followerGrowth(tx, clientId, day(-30), day(1));
  });
}
