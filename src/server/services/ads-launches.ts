import { z } from "zod";
import { many, maybeOne, one, systemCtx, userCtx, withTx, type Queryable } from "../db";
import type { AuthContext } from "../auth/types";
import { assertCan } from "../authz/permissions";
import { ConflictError, IntegrationError, NotFoundError, ValidationError } from "../errors";
import type { MetaAdsClient } from "../integrations/meta-ads";
import { socialFetch } from "../integrations/social/http";
import { enqueueJob, type Job } from "../jobs/queue";
import { buildStorySpec, modelProblem } from "@/lib/ads/ad-spec";
import { withMeta } from "./ads-actions";
import { peopleShown, rightsText } from "./appearances";
import { audit, userActor, type AuditActor } from "./audit";
import { getMediaFile } from "./media";
import { notifyAdActionDecided, notifyAdActionRequested } from "./notifications";

/**
 * Criar anúncio na Meta a partir de um criativo aprovado. O anúncio entra num
 * conjunto que já existe, copia o destino de um anúncio modelo e nasce sempre
 * pausado: ligar é outra decisão, em Campanhas. A verba e o público não mudam.
 */
export const AD_LAUNCH_JOB = "ads.launch";
/** A Meta processa o vídeo; depois disto a tarefa volta mais tarde. */
const VIDEO_WAIT_MS = 100_000;
const VIDEO_STEP_MS = 5_000;

export type AdLaunchStatus = "pending" | "running" | "done" | "failed" | "rejected";

export interface AdLaunch {
  id: string;
  clientId: string;
  clientName: string;
  creativeId: string | null;
  campaignId: string | null;
  name: string;
  headline: string;
  adsetName: string;
  modelName: string;
  link: string | null;
  assetId: string | null;
  status: AdLaunchStatus;
  rightsNote: string | null;
  error: string | null;
  requestedByName: string | null;
  requestedAt: string;
  decidedByName: string | null;
  decidedAt: string | null;
  /** Abre o anúncio no Gerenciador da Meta. */
  metaUrl: string | null;
}

type Row = {
  id: string;
  organization_id: string;
  client_id: string;
  client_name: string;
  creative_id: string | null;
  campaign_id: string | null;
  asset_id: string | null;
  name: string;
  headline: string;
  primary_text: string;
  description: string;
  link: string | null;
  status: AdLaunchStatus;
  rights_note: string | null;
  error: string | null;
  attempt: number;
  requested_by: string | null;
  requested_by_name: string | null;
  requested_at: Date;
  decided_by_name: string | null;
  decided_at: Date | null;
  model_external_id: string;
  model_name: string;
  adset_id: string | null;
  adset_external_id: string | null;
  adset_name: string | null;
  result_type: string;
  ad_account_id: string;
  account_external_id: string;
  connection_id: string | null;
  meta_image_hash: string | null;
  meta_video_id: string | null;
  meta_creative_id: string | null;
  meta_ad_id: string | null;
};

const SELECT = `SELECT l.*, c.name AS client_name, m.external_id AS model_external_id, m.name AS model_name, s.id AS adset_id, s.external_id AS adset_external_id,
       s.name AS adset_name, s.parent_id AS campaign_id, m.result_type, m.ad_account_id, a.external_id AS account_external_id, a.connection_id,
       r.name AS requested_by_name, d.name AS decided_by_name
  FROM ad_launches l JOIN clients c ON c.id = l.client_id JOIN ad_entities m ON m.id = l.model_ad_id JOIN ad_accounts a ON a.id = m.ad_account_id
  LEFT JOIN ad_entities s ON s.id = m.parent_id LEFT JOIN users r ON r.id = l.requested_by LEFT JOIN users d ON d.id = l.decided_by`;

/** Pedidos de um criativo ou os que esperam decisão. */
export async function listAdLaunches(
  auth: AuthContext,
  filter: { creativeId: string } | { open: true; clientId?: string },
): Promise<AdLaunch[]> {
  assertCan(auth.role, "ads.view");
  const rows = await withTx(userCtx(auth.userId), (tx) =>
    "creativeId" in filter
      ? many<Row>(
          tx,
          `${SELECT} WHERE l.organization_id = $1 AND l.creative_id = $2 ORDER BY l.requested_at DESC LIMIT 20`,
          [auth.organizationId, filter.creativeId],
        )
      : many<Row>(
          tx,
          `${SELECT} WHERE l.organization_id = $1 AND l.status IN ('pending', 'running') AND c.status <> 'archived' AND ($2::uuid IS NULL OR l.client_id = $2)
           ORDER BY l.requested_at LIMIT 50`,
          [auth.organizationId, filter.clientId ?? null],
        ),
  );
  return rows.map((r) => ({
    id: r.id,
    clientId: r.client_id,
    clientName: r.client_name,
    creativeId: r.creative_id,
    campaignId: r.campaign_id,
    name: r.name,
    headline: r.headline,
    adsetName: r.adset_name ?? "",
    modelName: r.model_name,
    link: r.link,
    assetId: r.asset_id,
    status: r.status,
    rightsNote: r.rights_note,
    error: r.error,
    requestedByName: r.requested_by_name,
    requestedAt: r.requested_at.toISOString(),
    decidedByName: r.decided_by_name,
    decidedAt: r.decided_at?.toISOString() ?? null,
    metaUrl: r.meta_ad_id
      ? `https://adsmanager.facebook.com/adsmanager/manage/ads?act=${r.account_external_id}&selected_ad_ids=${r.meta_ad_id}`
      : null,
  }));
}

export interface LaunchOptions {
  /** Anúncios que podem servir de modelo, por campanha. */
  models: Array<{ id: string; name: string; adset: string; campaign: string; active: boolean }>;
  files: Array<{ id: string; label: string; kind: "image" | "video"; fromCreative: boolean }>;
}

export async function launchOptions(auth: AuthContext, creativeId: string): Promise<LaunchOptions> {
  assertCan(auth.role, "ads.manage");
  return withTx(userCtx(auth.userId), async (tx) => {
    const k = await maybeOne<{ client_id: string; campaign_id: string | null }>(
      tx,
      "SELECT client_id, campaign_id FROM ad_creatives WHERE id = $1 AND organization_id = $2",
      [creativeId, auth.organizationId],
    );
    if (!k) throw new NotFoundError("Criativo não encontrado.");
    const models = await many<LaunchOptions["models"][number]>(
      tx,
      `SELECT e.id, e.name, s.name AS adset, g.name AS campaign, coalesce(e.effective_status = 'ACTIVE', false) AS active
       FROM ad_entities e JOIN ad_entities s ON s.id = e.parent_id JOIN ad_entities g ON g.id = s.parent_id
       JOIN ad_accounts a ON a.id = e.ad_account_id
       WHERE e.client_id = $1 AND e.level = 'ad' AND a.platform = 'meta' AND NOT a.is_demo AND a.connection_id IS NOT NULL
         AND e.status IN ('ACTIVE', 'PAUSED') AND s.status IN ('ACTIVE', 'PAUSED') AND g.status IN ('ACTIVE', 'PAUSED')
       ORDER BY (g.id = $2) DESC NULLS LAST, active DESC, g.name, s.name, e.name LIMIT 200`,
      [k.client_id, k.campaign_id],
    );
    const files = await many<{ id: string; filename: string; alt_text: string; mime_type: string; own: boolean }>(
      tx,
      `SELECT m.id, m.filename, m.alt_text, m.mime_type, coalesce(x.own, false) AS own
       FROM media_assets m LEFT JOIN LATERAL (SELECT true AS own FROM creative_media k WHERE k.asset_id = m.id AND k.creative_id = $2 LIMIT 1) x ON true
       WHERE m.client_id = $1 AND m.deleted_at IS NULL AND m.kind IN ('image', 'video') AND m.mime_type = ANY($3)
       ORDER BY own DESC, m.created_at DESC LIMIT 80`,
      [k.client_id, creativeId, ACCEPTED],
    );
    return {
      models,
      files: files.map((f) => ({
        id: f.id,
        label: f.alt_text || f.filename,
        kind: f.mime_type.startsWith("video/") ? "video" : "image",
        fromCreative: f.own,
      })),
    };
  });
}

const SYSTEM_ACTOR: AuditActor = { type: "system" };

const ACCEPTED = ["image/jpeg", "image/png", "video/mp4", "video/quicktime"];

const RequestSchema = z.object({
  creativeId: z.string().uuid(),
  modelId: z.string().uuid("Escolha o anúncio modelo."),
  assetId: z.string().uuid("Escolha a imagem ou o vídeo."),
  name: z.string().trim().min(1, "Dê um nome ao anúncio.").max(200, "Use até 200 caracteres."),
  link: z
    .string()
    .trim()
    .max(2000)
    .refine((v) => v === "" || (URL.canParse(v) && new URL(v).protocol === "https:"), "Use um endereço com https://.")
    .default(""),
  rightsConfirmed: z.boolean().default(false),
});

export async function requestAdLaunch(
  auth: AuthContext,
  raw: z.input<typeof RequestSchema>,
  opts: { apply?: boolean } = {},
): Promise<{ id: string; message: string }> {
  assertCan(auth.role, "ads.manage");
  if (opts.apply) assertCan(auth.role, "ads.approve");
  const v = RequestSchema.safeParse(raw);
  if (!v.success) {
    const i = v.error.issues[0]!;
    throw new ValidationError(i.message, { [String(i.path[0])]: i.message });
  }
  const input = v.data;
  const x = await withTx(userCtx(auth.userId), async (tx) => {
    const k = await maybeOne<{
      client_id: string;
      client_name: string;
      archived: boolean;
      status: string;
      is_demo: boolean;
      headline: string;
      primary_text: string;
      description: string;
    }>(
      tx,
      `SELECT k.client_id, c.name AS client_name, c.status = 'archived' AS archived, k.status, k.is_demo, k.headline, k.primary_text, k.description
       FROM ad_creatives k JOIN clients c ON c.id = k.client_id WHERE k.id = $1 AND k.organization_id = $2`,
      [input.creativeId, auth.organizationId],
    );
    if (!k) throw new NotFoundError("Criativo não encontrado.");
    if (k.archived) throw new ConflictError("Cliente arquivado.");
    if (k.status !== "approved") throw new ConflictError("Aprove o criativo antes de levar para a Meta.");
    if (k.is_demo) throw new ConflictError("Este criativo é de demonstração e não vai para a Meta.");
    const m = await maybeOne<{
      external_id: string;
      adset_name: string;
      connection_id: string | null;
      account_external_id: string;
    }>(
      tx,
      `SELECT e.external_id, s.name AS adset_name, a.connection_id, a.external_id AS account_external_id
       FROM ad_entities e JOIN ad_entities s ON s.id = e.parent_id JOIN ad_accounts a ON a.id = e.ad_account_id
       WHERE e.id = $1 AND e.client_id = $2 AND e.level = 'ad' AND a.platform = 'meta' AND NOT a.is_demo`,
      [input.modelId, k.client_id],
    );
    if (!m) throw new NotFoundError("Anúncio modelo não encontrado neste cliente.");
    const asset = await maybeOne<{ mime_type: string }>(
      tx,
      "SELECT mime_type FROM media_assets WHERE id = $1 AND client_id = $2 AND deleted_at IS NULL",
      [input.assetId, k.client_id],
    );
    if (!asset || !ACCEPTED.includes(asset.mime_type))
      throw new ValidationError("Escolha uma imagem JPG ou PNG, ou um vídeo MP4 ou MOV, deste cliente.");
    return { ...k, model: m, rights: await rightsOf(tx, k.client_id, input.assetId) };
  });
  if (x.rights && !input.rightsConfirmed)
    throw new ValidationError(
      `Falta autorização de uso para anúncio. ${x.rights} Registre a autorização em Parcerias ou confirme abaixo que quer anunciar assim mesmo.`,
      { rights: x.rights },
    );
  // Lê o modelo agora: um modelo que não serve aparece no pedido, não depois da aprovação.
  await withMeta(auth.organizationId, x.model.connection_id, async (client) => {
    await readModel(client, x.model.external_id, x.model.account_external_id, Boolean(input.link));
  });
  const { id } = await withTx(userCtx(auth.userId), async (tx) => {
    const row = await one<{ id: string }>(
      tx,
      `INSERT INTO ad_launches (organization_id, client_id, creative_id, asset_id, model_ad_id, name, headline, primary_text, description, link, rights_note, requested_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) RETURNING id`,
      [
        auth.organizationId,
        x.client_id,
        input.creativeId,
        input.assetId,
        input.modelId,
        input.name,
        x.headline,
        x.primary_text,
        x.description,
        input.link || null,
        x.rights || null,
        auth.userId,
      ],
    );
    await audit(tx, userActor(auth), {
      organizationId: auth.organizationId,
      clientId: x.client_id,
      action: "ads.launch_requested",
      entityType: "ad_launch",
      entityId: row.id,
      metadata: { title: input.name, ...(x.rights ? { withoutAuthorization: x.rights } : {}) },
    });
    return row;
  });
  if (opts.apply) return { id, ...(await decideAdLaunch(auth, id, "approve")) };
  await notifyAdActionRequested({
    organizationId: auth.organizationId,
    requestedBy: auth.userId,
    requestedByName: auth.userName,
    clientName: x.client_name,
    name: input.name,
    summary: `Criar anúncio pausado no conjunto ${x.model.adset_name}`,
    reason: x.rights ? `Sem autorização de uso: ${x.rights}` : "",
  });
  return { id, message: "Pedido enviado. O anúncio só vai para a Meta depois da aprovação da administração." };
}

/** Problemas de autorização, hoje, de quem aparece no arquivo. */
const rightsOf = async (tx: Queryable, clientId: string, assetId: string) =>
  rightsText(await peopleShown(tx, clientId, { mediaAssetId: assetId }, "anuncios", new Date()));

async function readModel(client: MetaAdsClient, adId: string, accountId: string, changesLink: boolean) {
  const model = await client.adModel(adId);
  if (model.accountId !== accountId)
    throw new ConflictError("O anúncio modelo não é mais da conta de anúncios ligada ao cliente.");
  const problem = modelProblem(model.spec, changesLink);
  if (problem) throw new ValidationError(problem, { modelId: problem });
  if (!model.adsetId) throw new ConflictError("O anúncio modelo está sem conjunto na Meta.");
  return { spec: model.spec!, adsetId: model.adsetId, urlTags: model.urlTags };
}

async function load(auth: AuthContext, id: string): Promise<Row> {
  const row = z.string().uuid().safeParse(id).success
    ? await withTx(userCtx(auth.userId), (tx) =>
        maybeOne<Row>(tx, `${SELECT} WHERE l.id = $1 AND l.organization_id = $2`, [id, auth.organizationId]),
      )
    : null;
  if (!row) throw new NotFoundError("Pedido de anúncio não encontrado.");
  return row;
}

/** Aprovar (ou tentar de novo um que falhou) põe a criação na fila; recusar encerra. */
export async function decideAdLaunch(
  auth: AuthContext,
  id: string,
  decision: "approve" | "reject" | "retry",
): Promise<{ message: string }> {
  assertCan(auth.role, "ads.approve");
  const row = await load(auth, id);
  if (decision !== "reject") {
    if (!row.asset_id) throw new ConflictError("O arquivo deste anúncio foi removido da Mídia. Faça um novo pedido.");
    const rights = await withTx(userCtx(auth.userId), (tx) => rightsOf(tx, row.client_id, row.asset_id!));
    // Confirmado no pedido vale; um problema novo volta para quem pediu.
    if (rights && !row.rights_note)
      throw new ConflictError(`A autorização mudou depois do pedido. ${rights} Recuse e faça um novo pedido.`);
  }
  await withTx(systemCtx("ads.launch_decide"), async (tx) => {
    const won = await maybeOne<{ attempt: number }>(
      tx,
      `UPDATE ad_launches SET status = $2, decided_by = $3, decided_at = now(), error = NULL, attempt = attempt + 1,
              finished_at = CASE WHEN $2 = 'rejected' THEN now() END
       WHERE id = $1 AND status = $4 RETURNING attempt`,
      [id, decision === "reject" ? "rejected" : "running", auth.userId, decision === "retry" ? "failed" : "pending"],
    );
    if (!won) throw new ConflictError("Este pedido já foi decidido.");
    if (decision !== "reject")
      await enqueueJob(tx, {
        organizationId: auth.organizationId,
        clientId: row.client_id,
        type: AD_LAUNCH_JOB,
        payload: { launchId: id },
        idempotencyKey: `${AD_LAUNCH_JOB}:${id}:${won.attempt}`,
        createdBy: auth.userId,
        maxAttempts: 6,
      });
    await audit(tx, userActor(auth), {
      organizationId: auth.organizationId,
      clientId: row.client_id,
      action: decision === "reject" ? "ads.launch_rejected" : "ads.launch_approved",
      entityType: "ad_launch",
      entityId: id,
      metadata: { title: row.name },
    });
  });
  if (decision === "reject") {
    await tellRequester(row, auth.userId, "Pedido recusado. Nada foi criado na Meta.");
    return { message: "Pedido recusado. Nada foi criado na Meta." };
  }
  return { message: "Criando o anúncio na Meta, pausado. Leva cerca de um minuto; vídeos demoram mais." };
}

async function tellRequester(row: Row, actor: string | null, result: string): Promise<void> {
  if (!row.requested_by || row.requested_by === actor || !row.campaign_id) return;
  await notifyAdActionDecided({
    organizationId: row.organization_id,
    requestedBy: row.requested_by,
    campaignId: row.campaign_id,
    name: row.name,
    summary: "Criar anúncio",
    result,
  });
}

const save = (id: string, column: "meta_image_hash" | "meta_video_id" | "meta_creative_id", value: string) =>
  withTx(systemCtx("ads.launch_step"), (tx) =>
    tx.query(`UPDATE ad_launches SET ${column} = $2 WHERE id = $1`, [id, value]),
  );

/** Cada etapa fica gravada: se a tarefa voltar, continua de onde parou. */
export async function handleAdLaunch(job: Job, auth: AuthContext): Promise<Record<string, unknown>> {
  const row = await load(auth, String(job.payload.launchId ?? ""));
  if (row.status !== "running") return { skipped: true };
  const account = row.account_external_id;
  const adId = await withMeta(row.organization_id, row.connection_id, async (client) => {
    const model = await readModel(client, row.model_external_id, account, Boolean(row.link));
    let creativeId = row.meta_creative_id;
    if (!creativeId) {
      const media = await sendMedia(client, auth, row);
      const spec = buildStorySpec(model.spec, {
        headline: row.headline,
        primaryText: row.primary_text,
        description: row.description,
        link: row.link,
        media,
      });
      creativeId = await client.createCreative(account, row.name, spec, model.urlTags);
      await save(row.id, "meta_creative_id", creativeId);
    }
    return (
      (await client.adWithCreative(model.adsetId, creativeId)) ??
      (await client.createPausedAd(account, { name: row.name, adsetId: model.adsetId, creativeId }))
    );
  });
  await withTx(systemCtx("ads.launch_done"), async (tx) => {
    await tx.query(
      "UPDATE ad_launches SET status = 'done', meta_ad_id = $2, finished_at = now(), error = NULL WHERE id = $1",
      [row.id, adId],
    );
    // Já aparece em Campanhas, sem esperar a próxima leitura.
    await tx.query(
      `INSERT INTO ad_entities (organization_id, client_id, ad_account_id, level, external_id, parent_id, name, status, effective_status, result_type, creative_title, creative_body)
       VALUES ($1, $2, $3, 'ad', $4, $5, $6, 'PAUSED', 'PAUSED', $7, $8, $9) ON CONFLICT (ad_account_id, level, external_id) DO NOTHING`,
      [
        row.organization_id,
        row.client_id,
        row.ad_account_id,
        adId,
        row.adset_id,
        row.name,
        row.result_type,
        row.headline,
        row.primary_text,
      ],
    );
    await audit(tx, SYSTEM_ACTOR, {
      organizationId: row.organization_id,
      clientId: row.client_id,
      action: "ads.launch_done",
      entityType: "ad_launch",
      entityId: row.id,
      metadata: { title: row.name, adId },
    });
  });
  await tellRequester(row, null, "Anúncio criado na Meta, pausado. Para começar a rodar, religue em Campanhas.");
  return { launchId: row.id, adId };
}

async function sendMedia(client: MetaAdsClient, auth: AuthContext, row: Row) {
  const account = row.account_external_id;
  if (row.meta_image_hash && !row.meta_video_id) return { kind: "image" as const, hash: row.meta_image_hash };
  const file = row.asset_id ? await getMediaFile(auth, row.asset_id).catch(() => null) : null;
  if (!file) throw new ConflictError("O arquivo deste anúncio foi removido da Mídia. Faça um novo pedido.");
  if (!file.mimeType.startsWith("video/")) {
    const hash = await client.uploadImage(account, file.data);
    await save(row.id, "meta_image_hash", hash);
    return { kind: "image" as const, hash };
  }
  let videoId = row.meta_video_id;
  if (!videoId) {
    videoId = await client.uploadVideo(account, row.name, file);
    await save(row.id, "meta_video_id", videoId);
  }
  const picture = await waitVideo(client, videoId);
  let coverHash = row.meta_image_hash;
  if (!coverHash) {
    // A Meta não aceita o endereço da própria capa: ela é baixada e enviada como imagem.
    const res = await socialFetch(picture, { network: "a Meta" });
    if (!res.ok)
      throw new IntegrationError("Não foi possível ler a capa do vídeo na Meta.", true, { providerCode: "meta_error" });
    coverHash = await client.uploadImage(account, Buffer.from(await res.arrayBuffer()));
    await save(row.id, "meta_image_hash", coverHash);
  }
  return { kind: "video" as const, videoId, coverHash };
}

let videoStep = VIDEO_STEP_MS;
/** Usado nos testes. */
export function setVideoStep(ms: number | undefined): void {
  videoStep = ms ?? VIDEO_STEP_MS;
}

async function waitVideo(client: MetaAdsClient, videoId: string): Promise<string> {
  const deadline = Date.now() + (videoStep * VIDEO_WAIT_MS) / VIDEO_STEP_MS;
  for (;;) {
    const { status, picture } = await client.videoState(videoId);
    if (status === "error" || status === "expired")
      throw new IntegrationError("A Meta não conseguiu processar o vídeo. Confira o formato e o tamanho.", false, {
        providerCode: "video_error",
      });
    if (status === "ready" && picture && metaHost(picture)) return picture;
    if (Date.now() > deadline)
      throw new IntegrationError(
        "A Meta ainda está processando o vídeo. O PRISMA confere de novo em instantes.",
        true,
        {
          providerCode: "video_processing",
        },
      );
    await new Promise((r) => setTimeout(r, videoStep));
  }
}

function metaHost(url: string): boolean {
  if (!URL.canParse(url)) return false;
  const u = new URL(url);
  return u.protocol === "https:" && /(^|\.)(fbcdn\.net|facebook\.com|cdninstagram\.com)$/.test(u.hostname);
}

export async function markAdLaunchFailed(tx: Queryable, job: Job, message: string): Promise<void> {
  const row = await maybeOne<{ client_id: string; name: string }>(
    tx,
    "UPDATE ad_launches SET status = 'failed', error = $2, finished_at = now() WHERE id = $1 AND status = 'running' RETURNING client_id, name",
    [String(job.payload.launchId ?? ""), message.slice(0, 1000)],
  );
  if (row)
    await audit(tx, SYSTEM_ACTOR, {
      organizationId: job.organization_id,
      clientId: row.client_id,
      action: "ads.launch_failed",
      entityType: "ad_launch",
      entityId: String(job.payload.launchId),
      metadata: { title: row.name, error: message.slice(0, 300) },
    });
}
