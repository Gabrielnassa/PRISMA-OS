import { z } from "zod";
import { many, maybeOne, userCtx, withTx, type Queryable } from "../db";
import type { AuthContext } from "../auth/types";
import { assertCan } from "../authz/permissions";
import { NotFoundError, ValidationError } from "../errors";
import { dateInTimeZone } from "@/lib/ads/dates";
import { AGENCY_TIME_ZONE } from "@/lib/schedule-time";
import { usageProblem, type Channel } from "@/lib/partners";
import { audit, userActor } from "./audit";

/**
 * Quem aparece em cada peça, foto ou vídeo. É o que permite conferir a
 * autorização de uso antes de publicar ou anunciar: marcar o arquivo vale para
 * todas as peças que o usam.
 */

/** Uma peça (pela versão que vai sair) ou um arquivo da Mídia. */
export type UsageTarget = { contentId: string; versionId: string | null } | { mediaAssetId: string };

export interface PersonShown {
  partnerId: string;
  name: string;
  /** Veio da foto ou do vídeo usado, não da marcação na própria peça. */
  viaMedia: boolean;
  /** Por que não pode aparecer neste canal e data; nulo quando está autorizada. */
  problem: string | null;
}

export async function peopleShown(
  tx: Queryable,
  clientId: string,
  target: UsageTarget,
  channel: Channel,
  at: Date,
): Promise<PersonShown[]> {
  const [contentId, versionId, mediaId] =
    "mediaAssetId" in target ? [null, null, target.mediaAssetId] : [target.contentId, target.versionId, null];
  const rows = await many<{
    partner_id: string;
    name: string;
    via_media: boolean;
    terms: Array<{
      startsOn: string;
      endsOn: string | null;
      channels: string[];
      closedReason: "retirado" | "revogada" | null;
    }>;
  }>(
    tx,
    `SELECT p.id AS partner_id, p.name, bool_and(a.media_asset_id IS NOT NULL) AS via_media,
            (SELECT coalesce(jsonb_agg(jsonb_build_object('startsOn', t.starts_on, 'endsOn', t.ends_on, 'channels', t.channels, 'closedReason', t.closed_reason)), '[]'::jsonb)
             FROM partner_authorizations t WHERE t.partner_id = p.id) AS terms
     FROM partner_appearances a JOIN partners p ON p.id = a.partner_id
     WHERE a.client_id = $1 AND (
       a.content_item_id = $2 OR a.media_asset_id = $4
       OR (a.media_asset_id IS NOT NULL AND EXISTS (
         SELECT 1 FROM content_versions v WHERE v.id = $3 AND strpos(v.document::text, a.media_asset_id::text) > 0)))
     GROUP BY p.id, p.name ORDER BY p.name`,
    [clientId, contentId, versionId, mediaId],
  );
  const on = dateInTimeZone(at, AGENCY_TIME_ZONE);
  return rows.map((r) => ({
    partnerId: r.partner_id,
    name: r.name,
    viaMedia: r.via_media,
    problem: usageProblem(r.terms, channel, on),
  }));
}

/** "Rui Teste: a autorização vale até 10/12/2026." Vazio quando está tudo autorizado. */
export const rightsText = (people: PersonShown[]): string =>
  people
    .filter((p) => p.problem)
    .map((p) => `${p.name}: ${p.problem}.`)
    .join(" ");

/** Para a tela: quem aparece na peça ou no arquivo hoje. */
export async function getPeopleShown(
  auth: AuthContext,
  clientId: string,
  target: UsageTarget,
  channel: Channel = "organico",
): Promise<PersonShown[]> {
  return withTx(userCtx(auth.userId), (tx) => peopleShown(tx, clientId, target, channel, new Date()));
}

/** Pessoas que podem ser marcadas (as parcerias do cliente) e quem já está em cada arquivo. */
export async function peopleOptions(
  auth: AuthContext,
  clientId: string,
  mediaIds: string[] = [],
): Promise<{ options: Array<{ id: string; name: string }>; byMedia: Record<string, string[]> }> {
  return withTx(userCtx(auth.userId), async (tx) => {
    const options = await many<{ id: string; name: string }>(
      tx,
      "SELECT id, name FROM partners WHERE client_id = $1 AND organization_id = $2 ORDER BY name",
      [clientId, auth.organizationId],
    );
    const marked = mediaIds.length
      ? await many<{ media_asset_id: string; partner_ids: string[] }>(
          tx,
          "SELECT media_asset_id, array_agg(partner_id) AS partner_ids FROM partner_appearances WHERE media_asset_id = ANY($1::uuid[]) GROUP BY 1",
          [mediaIds],
        )
      : [];
    return { options, byMedia: Object.fromEntries(marked.map((m) => [m.media_asset_id, m.partner_ids])) };
  });
}

const PeopleSchema = z.array(z.string().uuid()).max(50);

/** Define quem aparece. Substitui a marcação anterior da mesma peça ou arquivo. */
export async function setPeopleShown(
  auth: AuthContext,
  target: { contentId: string } | { mediaAssetId: string },
  partnerIds: string[],
): Promise<void> {
  assertCan(auth.role, "partners.manage");
  const ids = [...new Set(PeopleSchema.parse(partnerIds))];
  const [table, column, id] =
    "contentId" in target
      ? (["content_items", "content_item_id", target.contentId] as const)
      : (["media_assets", "media_asset_id", target.mediaAssetId] as const);
  if (!z.string().uuid().safeParse(id).success) throw new NotFoundError("Item não encontrado.");
  await withTx(userCtx(auth.userId), async (tx) => {
    const item = await maybeOne<{ client_id: string }>(
      tx,
      `SELECT client_id FROM ${table} WHERE id = $1 AND organization_id = $2 FOR UPDATE`,
      [id, auth.organizationId],
    );
    if (!item) throw new NotFoundError("Item não encontrado.");
    const valid = await many<{ id: string }>(
      tx,
      "SELECT id FROM partners WHERE id = ANY($1::uuid[]) AND client_id = $2",
      [ids, item.client_id],
    );
    if (valid.length !== ids.length)
      throw new ValidationError("Uma das pessoas não é deste cliente. Atualize a página.");
    await tx.query(`DELETE FROM partner_appearances WHERE ${column} = $1 AND partner_id <> ALL($2::uuid[])`, [id, ids]);
    await tx.query(
      `INSERT INTO partner_appearances (organization_id, client_id, partner_id, ${column}, created_by)
       SELECT $1, $2, x, $3, $4 FROM unnest($5::uuid[]) x ON CONFLICT DO NOTHING`,
      [auth.organizationId, item.client_id, id, auth.userId, ids],
    );
    await audit(tx, userActor(auth), {
      organizationId: auth.organizationId,
      clientId: item.client_id,
      action: "partner.appearances_set",
      entityType: "contentId" in target ? "content_item" : "media_asset",
      entityId: id,
      metadata: { partnerIds: ids },
    });
  });
}

/** Onde a pessoa aparece, para tirar do ar quando a autorização acaba. */
export async function partnerAppearances(
  auth: AuthContext,
  partnerId: string,
): Promise<Array<{ id: string; title: string; href: string; live: number }>> {
  return withTx(userCtx(auth.userId), async (tx) => {
    const rows = await many<{ kind: "content" | "media"; id: string; title: string; live: number }>(
      tx,
      `WITH pieces AS (
         SELECT ci.id, ci.title FROM content_items ci WHERE ci.organization_id = $2 AND (
           EXISTS (SELECT 1 FROM partner_appearances a WHERE a.partner_id = $1 AND a.content_item_id = ci.id)
           OR EXISTS (SELECT 1 FROM partner_appearances a JOIN content_versions v ON v.id = coalesce(ci.approved_version_id, ci.current_version_id)
                      WHERE a.partner_id = $1 AND a.client_id = ci.client_id AND a.media_asset_id IS NOT NULL AND strpos(v.document::text, a.media_asset_id::text) > 0)))
       SELECT 'content' AS kind, p.id, p.title,
              (SELECT count(*)::int FROM publications x WHERE x.content_item_id = p.id AND x.status = 'published') AS live FROM pieces p
       UNION ALL
       SELECT 'media', m.id, m.filename,
              (SELECT count(*)::int FROM publications x WHERE x.media_asset_id = m.id AND x.status = 'published')
       FROM partner_appearances a JOIN media_assets m ON m.id = a.media_asset_id AND m.deleted_at IS NULL WHERE a.partner_id = $1
       ORDER BY live DESC, title LIMIT 100`,
      [partnerId, auth.organizationId],
    );
    return rows.map((r) => ({
      id: r.id,
      title: r.title,
      href: r.kind === "content" ? `/conteudos/${r.id}` : `/api/media/${r.id}`,
      live: r.live,
    }));
  });
}
