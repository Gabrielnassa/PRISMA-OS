import crypto from "node:crypto";
import { z } from "zod";
import { many, maybeOne, one, systemCtx, userCtx, withTx, type Queryable } from "../db";
import type { AuthContext } from "../auth/types";
import { assertCan, can } from "../authz/permissions";
import {
  ConflictError,
  ForbiddenError,
  IntegrationError,
  NotFoundError,
  ProviderNotConfiguredError,
  RateLimitError,
  ValidationError,
} from "../errors";
import { aiMode, loadAiSetup } from "../ai/connections";
import { aiFetch } from "../ai/gateway";
import { generateImage, generateVideo, type MediaImage, type MediaResult } from "../ai/media";
import type { TokenUsage } from "../ai/types";
import { env } from "../env";
import { enqueueJob, type Job } from "../jobs/queue";
import { runAiSkill } from "../orchestrator";
import { buildClientContext } from "../orchestrator/context";
import { svgToPng } from "../render/engine";
import { adCreativesSkill } from "../skills/ad-creatives";
import type { BrandProfile } from "@/lib/brand";
import { unverifiedNumbers } from "@/lib/consultant/team";
import {
  IMAGE_MODELS,
  LIBRARY_MODEL,
  RATIOS,
  VIDEO_MODEL,
  VIDEO_SECONDS,
  type CreativeStatus,
  type ImageModel,
  type Ratio,
} from "@/lib/creatives";
import { OBJECTIVE_LABELS } from "@/lib/ads/results";
import { VERDICT_LABELS } from "@/lib/ads/verdict";
import { getCampaign } from "./ads-campaigns";
import { audit, userActor } from "./audit";
import { loadBrandProfile, requireClient } from "./clients";
import { assertWithinBudget, computeCostUsd, currentPrice } from "./costs";
import { getMediaFile, uploadMedia } from "./media";

/**
 * Criativos de anúncio com IA: variações de texto a partir da campanha, imagens
 * e vídeos de cada uma e a aprovação. Nada vai para a Meta por aqui.
 */

export const CREATIVE_JOB = "creative.media";
/** Imagens e vídeos em andamento ao mesmo tempo, por cliente. */
const MAX_RUNNING = 6;
const MAX_REFERENCES = 3;
/** Abaixo do limite de 5 minutos que o Node dá à espera pela resposta. */
const VIDEO_TIMEOUT_MS = 290_000;
export const CREATIVES_PAGE = 24;

export interface CreativeSummary {
  id: string;
  clientId: string;
  clientName: string;
  campaignId: string | null;
  campaignName: string | null;
  angle: string;
  headline: string;
  status: CreativeStatus;
  isDemo: boolean;
  /** Imagem pronta mais nova. */
  coverId: string | null;
  images: number;
  videos: number;
  createdAt: string;
}

export interface CreativeMedia {
  id: string;
  kind: "image" | "video";
  ratio: Ratio;
  seconds: number | null;
  provider: string;
  model: string;
  status: "pending" | "running" | "done" | "failed";
  /** Arquivo na biblioteca; vazio enquanto não fica pronto ou se foi removido de lá. */
  assetId: string | null;
  error: string | null;
  costUsd: number | null;
  createdAt: string;
}

export interface CreativeDetail extends CreativeSummary {
  hypothesis: string;
  primaryText: string;
  description: string;
  visual: string;
  motion: string;
  toCheck: string[];
  decidedByName: string | null;
  decidedAt: string | null;
  createdByName: string | null;
  media: CreativeMedia[];
  /** As outras variações do mesmo pedido. */
  siblings: Array<{ id: string; angle: string; status: CreativeStatus }>;
}

const isUuid = (v: string) => z.string().uuid().safeParse(v).success;

type SummaryRow = {
  id: string;
  client_id: string;
  client_name: string;
  campaign_id: string | null;
  campaign_name: string | null;
  angle: string;
  headline: string;
  status: CreativeStatus;
  is_demo: boolean;
  cover_id: string | null;
  images: number;
  videos: number;
  created_at: Date;
};

const SUMMARY = `SELECT k.id, k.client_id, c.name AS client_name, k.campaign_id, e.name AS campaign_name, k.angle, k.headline, k.status, k.is_demo,
    k.created_at, v.cover_id, coalesce(v.images, 0)::int AS images, coalesce(v.videos, 0)::int AS videos
  FROM ad_creatives k JOIN clients c ON c.id = k.client_id LEFT JOIN ad_entities e ON e.id = k.campaign_id
  LEFT JOIN LATERAL (
    SELECT (array_agg(a.id ORDER BY m.created_at DESC) FILTER (WHERE m.kind = 'image'))[1] AS cover_id,
           count(*) FILTER (WHERE m.kind = 'image') AS images, count(*) FILTER (WHERE m.kind = 'video') AS videos
    FROM creative_media m JOIN media_assets a ON a.id = m.asset_id AND a.deleted_at IS NULL
    WHERE m.creative_id = k.id AND m.status = 'done') v ON true`;

const toSummary = (r: SummaryRow): CreativeSummary => ({
  id: r.id,
  clientId: r.client_id,
  clientName: r.client_name,
  campaignId: r.campaign_id,
  campaignName: r.campaign_name,
  angle: r.angle,
  headline: r.headline,
  status: r.status,
  isDemo: r.is_demo,
  coverId: r.cover_id,
  images: r.images,
  videos: r.videos,
  createdAt: r.created_at.toISOString(),
});

/** Criativos dos clientes que a pessoa acessa; sem filtro de situação, os descartados ficam de fora. */
export async function listCreatives(
  auth: AuthContext,
  f: { clientId?: string; campaignId?: string; status?: CreativeStatus; page?: number } = {},
): Promise<{ items: CreativeSummary[]; total: number }> {
  const where = `k.organization_id = $1 AND ($2::uuid IS NULL OR k.client_id = $2) AND ($3::uuid IS NULL OR k.campaign_id = $3)
    AND CASE WHEN $4::text IS NULL THEN k.status <> 'discarded' ELSE k.status = $4 END`;
  const params = [auth.organizationId, f.clientId ?? null, f.campaignId ?? null, f.status ?? null];
  return withTx(userCtx(auth.userId), async (tx) => {
    const { n } = await one<{ n: number }>(tx, `SELECT count(*)::int AS n FROM ad_creatives k WHERE ${where}`, params);
    const rows = await many<SummaryRow>(
      tx,
      `${SUMMARY} WHERE ${where} ORDER BY k.created_at DESC, k.position LIMIT $5 OFFSET $6`,
      [...params, CREATIVES_PAGE, (Math.max(1, f.page ?? 1) - 1) * CREATIVES_PAGE],
    );
    return { items: rows.map(toSummary), total: n };
  });
}

export async function getCreative(auth: AuthContext, id: string): Promise<CreativeDetail> {
  if (!isUuid(id)) throw new NotFoundError("Criativo não encontrado.");
  return withTx(userCtx(auth.userId), async (tx) => {
    const r = await maybeOne<SummaryRow>(tx, `${SUMMARY} WHERE k.id = $1 AND k.organization_id = $2`, [
      id,
      auth.organizationId,
    ]);
    if (!r) throw new NotFoundError("Criativo não encontrado.");
    const x = await one<{
      hypothesis: string;
      primary_text: string;
      description: string;
      visual: string;
      motion: string;
      to_check: string[];
      batch_id: string;
      decided_by_name: string | null;
      decided_at: Date | null;
      created_by_name: string | null;
    }>(
      tx,
      `SELECT k.hypothesis, k.primary_text, k.description, k.visual, k.motion, k.to_check, k.batch_id, d.name AS decided_by_name, k.decided_at,
              u.name AS created_by_name
       FROM ad_creatives k LEFT JOIN users d ON d.id = k.decided_by LEFT JOIN users u ON u.id = k.created_by WHERE k.id = $1`,
      [id],
    );
    const media = await many<{
      id: string;
      kind: "image" | "video";
      ratio: Ratio;
      seconds: number | null;
      provider: string;
      model: string;
      status: CreativeMedia["status"];
      asset_id: string | null;
      error: string | null;
      cost: string | null;
      created_at: Date;
    }>(
      tx,
      `SELECT m.id, m.kind, m.ratio, m.seconds, m.provider, m.model, m.status, a.id AS asset_id, m.error,
              coalesce(r.cost_usd, r.estimated_cost_usd)::text AS cost, m.created_at
       FROM creative_media m LEFT JOIN media_assets a ON a.id = m.asset_id AND a.deleted_at IS NULL LEFT JOIN ai_runs r ON r.id = m.ai_run_id
       WHERE m.creative_id = $1 ORDER BY m.created_at DESC`,
      [id],
    );
    const siblings = await many<{ id: string; angle: string; status: CreativeStatus }>(
      tx,
      "SELECT id, angle, status FROM ad_creatives WHERE batch_id = $1 AND id <> $2 ORDER BY position",
      [x.batch_id, id],
    );
    return {
      ...toSummary(r),
      hypothesis: x.hypothesis,
      primaryText: x.primary_text,
      description: x.description,
      visual: x.visual,
      motion: x.motion,
      toCheck: x.to_check,
      decidedByName: x.decided_by_name,
      decidedAt: x.decided_at?.toISOString() ?? null,
      createdByName: x.created_by_name,
      media: media.map((m) => ({
        id: m.id,
        kind: m.kind,
        ratio: m.ratio,
        seconds: m.seconds,
        provider: m.provider,
        model: m.model,
        status: m.status,
        assetId: m.asset_id,
        error: m.error,
        costUsd: m.cost === null ? null : Number(m.cost),
        createdAt: m.created_at.toISOString(),
      })),
      siblings,
    };
  });
}

// ---------------------------------------------------------------------------
// Texto das variações
// ---------------------------------------------------------------------------

export const CreateCreativesSchema = z.object({
  clientId: z.string().uuid("Escolha o cliente."),
  campaignId: z.string().uuid().nullable().default(null),
  request: z.string().trim().max(2000, "O pedido passa de 2.000 caracteres.").default(""),
  count: z.coerce.number().int().min(1).max(5).default(3),
});

function parse<S extends z.ZodType>(schema: S, input: unknown): z.output<S> {
  const r = schema.safeParse(input);
  if (!r.success) throw new ValidationError(r.error.issues[0]?.message ?? "Confira os campos.");
  return r.data;
}

/** Números do anúncio que não aparecem no material do cliente nem no pedido: a equipe confere antes de aprovar. */
const numbersToCheck = (c: { headline: string; primaryText: string; description: string }, source: string) =>
  unverifiedNumbers([c.headline, c.primaryText, c.description].join("\n"), source);

const text = (max: number, label: string) =>
  z.string().trim().min(1, `Preencha: ${label}.`).max(max, `${label} passa de ${max} caracteres.`);

export const WriteCreativeSchema = z.object({
  clientId: z.string().uuid("Escolha o cliente."),
  campaignId: z.string().uuid().nullable().default(null),
  angle: text(200, "Nome do criativo"),
  headline: text(255, "Título"),
  primaryText: text(3000, "Texto principal"),
  description: z.string().trim().max(255, "Descrição passa de 255 caracteres.").default(""),
  visual: text(3000, "O que a imagem mostra"),
});

/** Criativo escrito pela equipe, sem IA. Daqui em diante segue o mesmo caminho dos outros. */
export async function writeCreative(
  auth: AuthContext,
  raw: z.input<typeof WriteCreativeSchema>,
): Promise<{ id: string }> {
  assertCan(auth.role, "content.create");
  const d = parse(WriteCreativeSchema, raw);
  return withTx(userCtx(auth.userId), async (tx) => {
    await requireActiveClient(tx, auth, d.clientId);
    if (
      d.campaignId &&
      !(await maybeOne(tx, "SELECT 1 FROM ad_entities WHERE id = $1 AND client_id = $2 AND level = 'campaign'", [
        d.campaignId,
        d.clientId,
      ]))
    )
      throw new ValidationError("A campanha é de outro cliente. Escolha de novo.");
    const row = await one<{ id: string }>(
      tx,
      `INSERT INTO ad_creatives (organization_id, client_id, campaign_id, batch_id, angle, headline, primary_text, description, visual, created_by)
       VALUES ($1, $2, $3, gen_random_uuid(), $4, $5, $6, $7, $8, $9) RETURNING id`,
      [
        auth.organizationId,
        d.clientId,
        d.campaignId,
        d.angle,
        d.headline,
        d.primaryText,
        d.description,
        d.visual,
        auth.userId,
      ],
    );
    await audit(tx, userActor(auth), {
      organizationId: auth.organizationId,
      clientId: d.clientId,
      action: "creative.written",
      entityType: "ad_creative",
      entityId: row.id,
      metadata: { campaignId: d.campaignId },
    });
    return row;
  });
}

/** Escreve as variações com IA (uma chamada) e guarda como rascunho. */
export async function createCreatives(
  auth: AuthContext,
  raw: z.input<typeof CreateCreativesSchema>,
): Promise<{ ids: string[] }> {
  assertCan(auth.role, "content.create");
  const input = parse(CreateCreativesSchema, raw);
  const detail = input.campaignId ? await getCampaign(auth, input.campaignId) : null;
  if (detail && detail.campaign.clientId !== input.clientId)
    throw new ValidationError("A campanha é de outro cliente. Escolha de novo.");
  if (!detail && !input.request)
    throw new ValidationError("Diga o que o anúncio precisa vender ou escolha uma campanha.");
  const { context, recent } = await withTx(userCtx(auth.userId), async (tx) => {
    await requireActiveClient(tx, auth, input.clientId);
    return {
      context: await buildClientContext(tx, auth.organizationId, input.clientId),
      recent: await many<{ angle: string }>(
        tx,
        "SELECT angle FROM ad_creatives WHERE client_id = $1 ORDER BY created_at DESC LIMIT 15",
        [input.clientId],
      ),
    };
  });
  const c = detail?.campaign;
  const diagnosis = detail?.diagnosis;
  const ads = (detail?.ads ?? [])
    .filter((a) => a.creativeTitle || a.creativeBody)
    .slice(0, 8)
    .map((a) => ({
      title: (a.creativeTitle ?? "").slice(0, 1000),
      text: (a.creativeBody ?? "").slice(0, 5000),
      verdict: VERDICT_LABELS[a.verdict],
    }));
  const r = await runAiSkill(adCreativesSkill, {
    auth,
    clientId: input.clientId,
    input: {
      count: input.count,
      request: input.request,
      campaign: c
        ? {
            name: c.name.slice(0, 500),
            objective: (c.objective ? (OBJECTIVE_LABELS[c.objective] ?? c.objective) : "Não informado").slice(0, 100),
            verdict: VERDICT_LABELS[c.verdict],
            summary: c.summary.slice(0, 1000),
            signals: detail!.evaluation.signals.slice(0, 20).map((s) => `${s.title}: ${s.detail}`.slice(0, 1800)),
            recommendation: (diagnosis?.recommendation ?? "").slice(0, 1300),
            ideas: (diagnosis?.ai?.ideas ?? [])
              .slice(0, 3)
              .map((i) => `${i.title}. ${i.hook} ${i.brief}`.slice(0, 2000)),
          }
        : null,
      ads,
      recentAngles: recent.map((x) => x.angle),
    },
    summary: { ...(c ? { campaign: c.name } : {}), count: input.count },
  });
  if (!r.output.variations.length)
    throw new IntegrationError("A IA não devolveu nenhuma variação aproveitável. Tente de novo.", false, {
      providerCode: "ai_rejected",
    });
  const source = [context.text, input.request, ...ads.flatMap((a) => [a.title, a.text])].join("\n");
  const batch = crypto.randomUUID();
  return withTx(userCtx(auth.userId), async (tx) => {
    const ids: string[] = [];
    for (const [i, v] of r.output.variations.entries()) {
      const row = await one<{ id: string }>(
        tx,
        `INSERT INTO ad_creatives (organization_id, client_id, campaign_id, batch_id, position, angle, hypothesis, headline, primary_text,
           description, visual, motion, to_check, ai_run_id, is_demo, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16) RETURNING id`,
        [
          auth.organizationId,
          input.clientId,
          input.campaignId,
          batch,
          i + 1,
          v.angle,
          v.hypothesis,
          v.headline,
          v.primaryText,
          v.description,
          v.visual,
          v.motion,
          numbersToCheck(v, source),
          r.runId,
          r.isDemo,
          auth.userId,
        ],
      );
      ids.push(row.id);
    }
    await audit(tx, userActor(auth), {
      organizationId: auth.organizationId,
      clientId: input.clientId,
      action: "creative.created",
      entityType: "ad_creative",
      entityId: ids[0]!,
      metadata: { count: ids.length, campaignId: input.campaignId },
    });
    return { ids };
  });
}

async function requireActiveClient(tx: Queryable, auth: AuthContext, clientId: string): Promise<void> {
  const client = await requireClient(tx, auth, clientId);
  if (client.status === "archived") throw new ConflictError("Este cliente está arquivado.");
}

/** Trava a linha para a mudança e confere o acesso. */
async function lockCreative(tx: Queryable, auth: AuthContext, id: string) {
  const row = isUuid(id)
    ? await maybeOne<{ id: string; client_id: string; status: CreativeStatus; angle: string }>(
        tx,
        "SELECT id, client_id, status, angle FROM ad_creatives WHERE id = $1 AND organization_id = $2 FOR UPDATE",
        [id, auth.organizationId],
      )
    : null;
  if (!row) throw new NotFoundError("Criativo não encontrado.");
  return row;
}

const requireDraft = (status: CreativeStatus) => {
  if (status !== "draft") throw new ConflictError("Este criativo já foi decidido. Reabra para mudar.");
};

export const UpdateCreativeSchema = z.object({
  headline: text(255, "Título"),
  primaryText: text(3000, "Texto principal"),
  description: z.string().trim().max(255, "Descrição passa de 255 caracteres."),
  visual: text(3000, "Imagem"),
  motion: z.string().trim().max(1500, "Movimento passa de 1.500 caracteres."),
});

export async function updateCreative(
  auth: AuthContext,
  id: string,
  raw: z.input<typeof UpdateCreativeSchema>,
): Promise<void> {
  assertCan(auth.role, "content.edit");
  const input = parse(UpdateCreativeSchema, raw);
  await withTx(userCtx(auth.userId), async (tx) => {
    const k = await lockCreative(tx, auth, id);
    requireDraft(k.status);
    // Quem edita responde pelo que escreveu: só seguem marcados os números que já estavam a conferir.
    await tx.query(
      `UPDATE ad_creatives SET headline = $2, primary_text = $3, description = $4, visual = $5, motion = $6,
         to_check = ARRAY(SELECT x FROM unnest(to_check) x WHERE strpos($2 || E'\\n' || $3 || E'\\n' || $4, x) > 0)
       WHERE id = $1`,
      [k.id, input.headline, input.primaryText, input.description, input.visual, input.motion],
    );
    await audit(tx, userActor(auth), {
      organizationId: auth.organizationId,
      clientId: k.client_id,
      action: "creative.updated",
      entityType: "ad_creative",
      entityId: k.id,
    });
  });
}

/** Aprova, descarta ou reabre. Aprovar (e desfazer a aprovação) é de quem aprova conteúdo. */
export async function decideCreative(auth: AuthContext, id: string, status: CreativeStatus): Promise<void> {
  const next = z.enum(["draft", "approved", "discarded"]).parse(status);
  await withTx(userCtx(auth.userId), async (tx) => {
    const k = await lockCreative(tx, auth, id);
    if (next === "approved" || k.status === "approved") assertCan(auth.role, "content.approve");
    else if (!can(auth.role, "content.edit") && !can(auth.role, "content.approve")) throw new ForbiddenError();
    if (k.status === next) return;
    if (next !== "draft") requireDraft(k.status);
    await tx.query(
      `UPDATE ad_creatives SET status = $2, decided_by = CASE WHEN $2 = 'draft' THEN NULL ELSE $3::uuid END,
         decided_at = CASE WHEN $2 = 'draft' THEN NULL ELSE now() END WHERE id = $1`,
      [k.id, next, auth.userId],
    );
    await audit(tx, userActor(auth), {
      organizationId: auth.organizationId,
      clientId: k.client_id,
      action: next === "draft" ? "creative.reopened" : `creative.${next}`,
      entityType: "ad_creative",
      entityId: k.id,
      metadata: { angle: k.angle, from: k.status },
    });
  });
}

// ---------------------------------------------------------------------------
// Imagem e vídeo
// ---------------------------------------------------------------------------

export interface MediaOptions {
  /** Modelos de imagem com chave conectada, na ordem de preferência. */
  images: ImageModel[];
  video: boolean;
  isDemo: boolean;
}

const DEMO_MODEL = { provider: "demo", model: "demo" } as const;

/** O que dá para gerar com as chaves conectadas. */
export async function mediaOptions(organizationId: string): Promise<MediaOptions> {
  const { mode } = aiMode();
  if (mode !== "real") return { images: [], video: false, isDemo: mode === "demo" };
  const { connections } = await loadAiSetup(organizationId);
  const has = (id: string) => connections.some((c) => c.id === id);
  return { images: IMAGE_MODELS.filter((m) => has(m.provider)), video: has(VIDEO_MODEL.provider), isDemo: false };
}

export const RequestMediaSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("image"),
    ratio: z.enum(RATIOS, "Escolha o formato."),
    /** Modelo de imagem; sem escolha, o primeiro conectado. */
    model: z.string().max(120).default(""),
    referenceIds: z
      .array(z.string().uuid())
      .max(MAX_REFERENCES, `Use até ${MAX_REFERENCES} fotos de referência.`)
      .default([]),
  }),
  z.object({
    kind: z.literal("video"),
    /** Imagem pronta deste criativo que vira vídeo. */
    sourceId: z.string().uuid("Escolha a imagem que vira vídeo."),
    seconds: z.coerce
      .number()
      .int()
      .refine((n) => (VIDEO_SECONDS as readonly number[]).includes(n), "Escolha a duração."),
  }),
]);

/** Pede uma imagem ou um vídeo. A geração roda na fila: demora de segundos a alguns minutos. */
export async function requestCreativeMedia(
  auth: AuthContext,
  creativeId: string,
  raw: z.input<typeof RequestMediaSchema>,
): Promise<{ id: string }> {
  assertCan(auth.role, "content.create");
  const input = parse(RequestMediaSchema, raw);
  const options = await mediaOptions(auth.organizationId);
  let chosen: { provider: string; model: string };
  if (input.kind === "video") {
    if (!options.video)
      throw new ProviderNotConfiguredError(
        "O vídeo usa o Gemini, que ainda não está conectado. A administração conecta em Integrações.",
      );
    chosen = VIDEO_MODEL;
  } else if (options.isDemo) chosen = DEMO_MODEL;
  else {
    const model = input.model ? options.images.find((m) => m.model === input.model) : options.images[0];
    if (!model)
      throw new ProviderNotConfiguredError(
        "Para gerar imagens, conecte o Gemini ou o ChatGPT em Integrações, com uma chave paga.",
      );
    chosen = model;
  }
  return withTx(userCtx(auth.userId), async (tx) => {
    const k = await lockCreative(tx, auth, creativeId);
    requireDraft(k.status);
    await requireActiveClient(tx, auth, k.client_id);
    await assertWithinBudget(tx, k.client_id);
    // Trava por cliente: dois pedidos ao mesmo tempo não passam juntos do limite.
    await tx.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`creative_media:${k.client_id}`]);
    const { n } = await one<{ n: number }>(
      tx,
      "SELECT count(*)::int AS n FROM creative_media WHERE client_id = $1 AND status IN ('pending', 'running')",
      [k.client_id],
    );
    if (n >= MAX_RUNNING)
      throw new RateLimitError(`Já há ${n} arquivos sendo gerados para este cliente. Espere algum ficar pronto.`);
    let ratio: Ratio = "9:16";
    if (input.kind === "image") {
      ratio = input.ratio;
      const refs = [...new Set(input.referenceIds)];
      const found = await many(
        tx,
        `SELECT id FROM media_assets WHERE id = ANY($1::uuid[]) AND client_id = $2 AND deleted_at IS NULL AND mime_type IN ('image/png', 'image/jpeg')`,
        [refs, k.client_id],
      );
      if (found.length !== refs.length)
        throw new ValidationError("Uma das fotos de referência não está mais disponível.");
    } else {
      const source = await maybeOne<{ ratio: Ratio }>(
        tx,
        `SELECT m.ratio FROM creative_media m JOIN media_assets a ON a.id = m.asset_id AND a.deleted_at IS NULL
         WHERE m.id = $1 AND m.creative_id = $2 AND m.kind = 'image' AND m.status = 'done'`,
        [input.sourceId, k.id],
      );
      if (!source) throw new ValidationError("Escolha uma imagem pronta deste criativo.");
      if (source.ratio !== "9:16")
        throw new ValidationError("O vídeo sai na vertical: gere antes uma imagem em 9:16 e escolha essa.");
    }
    const row = await one<{ id: string }>(
      tx,
      `INSERT INTO creative_media (organization_id, client_id, creative_id, kind, ratio, seconds, provider, model, source_media_id, reference_ids, requested_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING id`,
      [
        auth.organizationId,
        k.client_id,
        k.id,
        input.kind,
        ratio,
        input.kind === "video" ? input.seconds : null,
        chosen.provider,
        chosen.model,
        input.kind === "video" ? input.sourceId : null,
        input.kind === "image" ? [...new Set(input.referenceIds)] : [],
        auth.userId,
      ],
    );
    await enqueueJob(tx, {
      organizationId: auth.organizationId,
      clientId: k.client_id,
      type: CREATIVE_JOB,
      payload: { mediaId: row.id },
      idempotencyKey: `${CREATIVE_JOB}:${row.id}`,
      createdBy: auth.userId,
    });
    await audit(tx, userActor(auth), {
      organizationId: auth.organizationId,
      clientId: k.client_id,
      action: "creative.media_requested",
      entityType: "ad_creative",
      entityId: k.id,
      metadata: { kind: input.kind, ratio, model: chosen.model },
    });
    return row;
  });
}

/** Formato mais próximo. 9:16 só quando é mesmo vertical: é o que o vídeo exige. */
function closestRatio(width: number | null, height: number | null): Ratio {
  const r = width && height ? width / height : 1;
  if (Math.abs(r / (9 / 16) - 1) < 0.03) return "9:16";
  return r < 0.9 ? "4:5" : "1:1";
}

/** Usa no criativo uma imagem que já está na biblioteca do cliente. */
export async function attachCreativeImage(auth: AuthContext, creativeId: string, assetId: string): Promise<void> {
  assertCan(auth.role, "content.edit");
  if (!isUuid(assetId)) throw new ValidationError("Escolha uma imagem.");
  await withTx(userCtx(auth.userId), async (tx) => {
    const k = await lockCreative(tx, auth, creativeId);
    requireDraft(k.status);
    const a = await maybeOne<{ id: string; width: number | null; height: number | null }>(
      tx,
      `SELECT id, width, height FROM media_assets WHERE id = $1 AND client_id = $2 AND deleted_at IS NULL AND mime_type IN ('image/png', 'image/jpeg')`,
      [assetId, k.client_id],
    );
    if (!a) throw new ValidationError("Esta imagem não está mais disponível. Use JPG ou PNG.");
    if (await maybeOne(tx, "SELECT 1 FROM creative_media WHERE creative_id = $1 AND asset_id = $2", [k.id, a.id]))
      throw new ConflictError("Esta imagem já está no criativo.");
    await tx.query(
      `INSERT INTO creative_media (organization_id, client_id, creative_id, kind, ratio, provider, model, status, asset_id, requested_by, finished_at)
       VALUES ($1, $2, $3, 'image', $4, $5, $5, 'done', $6, $7, now())`,
      [auth.organizationId, k.client_id, k.id, closestRatio(a.width, a.height), LIBRARY_MODEL, a.id, auth.userId],
    );
    await audit(tx, userActor(auth), {
      organizationId: auth.organizationId,
      clientId: k.client_id,
      action: "creative.media_attached",
      entityType: "ad_creative",
      entityId: k.id,
      metadata: { assetId: a.id },
    });
  });
}

/** Tira do criativo a imagem que veio da biblioteca. O arquivo continua nos arquivos do cliente. */
export async function detachCreativeImage(auth: AuthContext, creativeId: string, mediaId: string): Promise<void> {
  assertCan(auth.role, "content.edit");
  if (!isUuid(mediaId)) throw new NotFoundError("Imagem não encontrada.");
  await withTx(userCtx(auth.userId), async (tx) => {
    const k = await lockCreative(tx, auth, creativeId);
    requireDraft(k.status);
    const { rows } = await tx.query<{ asset_id: string }>(
      `DELETE FROM creative_media m WHERE id = $1 AND creative_id = $2 AND provider = $3
         AND NOT EXISTS (SELECT 1 FROM creative_media v WHERE v.source_media_id = m.id AND v.status IN ('pending', 'running'))
       RETURNING asset_id`,
      [mediaId, k.id, LIBRARY_MODEL],
    );
    if (!rows[0]) throw new ConflictError("Esta imagem não pode sair agora. Recarregue a página.");
    await audit(tx, userActor(auth), {
      organizationId: auth.organizationId,
      clientId: k.client_id,
      action: "creative.media_detached",
      entityType: "ad_creative",
      entityId: k.id,
      metadata: { assetId: rows[0].asset_id },
    });
  });
}

function imagePrompt(visual: string, brand: BrandProfile, hasReferences: boolean): string {
  const v = brand.visual;
  return [
    "Crie uma fotografia publicitária realista para um anúncio no Instagram e no Facebook.",
    `Cena: ${visual}`,
    `Cores da marca, usadas com discrição no cenário e nos objetos: ${v.colors.primary}, ${v.colors.secondary}, ${v.colors.accent}.`,
    v.photoStyle ? `Estilo fotográfico da marca: ${v.photoStyle}` : "",
    v.restrictedElements ? `Não mostrar: ${v.restrictedElements}` : "",
    hasReferences
      ? "As imagens anexadas mostram o produto ou o lugar de verdade. Mantenha forma, cores, rótulo e proporções exatamente como estão nelas."
      : "",
    "Sem texto escrito, legendas, logotipos, marcas-d'água, molduras ou montagem. Uma única cena, com anatomia correta.",
  ]
    .filter(Boolean)
    .join("\n");
}

const videoPrompt = (visual: string, motion: string) =>
  [
    "Animate this image. Single continuous shot, no scene cuts. Keep the product, people, colors and framing exactly as in the image.",
    `Scene (in Brazilian Portuguese): ${visual}`,
    `Movement and sound (in Brazilian Portuguese): ${motion || "movimento de câmera lento e sutil, com som ambiente"}`,
    "No dialogue. No on-screen text, captions or logos.",
  ].join("\n");

/** Imagem do modo demonstração: só formas, nas cores da marca. */
function demoImage(brand: BrandProfile, ratio: Ratio): Buffer {
  const [w, h] = ratio.split(":").map((n) => Number(n) * 120) as [number, number];
  const { primary, secondary, accent } = brand.visual.colors;
  return svgToPng(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}"><rect width="${w}" height="${h}" fill="${primary}"/><rect y="${h * 0.62}" width="${w}" height="${h * 0.38}" fill="${secondary}"/><circle cx="${w / 2}" cy="${h * 0.5}" r="${w * 0.24}" fill="${accent}"/></svg>`,
    1080,
  );
}

const noRetry = (message: string) => Object.assign(new Error(message), { retryable: false, userSafe: true });

/** Gera o arquivo pedido, registra o custo e guarda na biblioteca do cliente. */
export async function handleCreativeMedia(job: Job, auth: AuthContext): Promise<Record<string, unknown>> {
  const id = String(job.payload.mediaId ?? "");
  const loaded = await withTx(userCtx(auth.userId), async (tx) => {
    const m = await maybeOne<{
      client_id: string;
      kind: "image" | "video";
      ratio: Ratio;
      seconds: number | null;
      provider: string;
      model: string;
      status: CreativeMedia["status"];
      reference_ids: string[];
      source_asset: string | null;
      visual: string;
      motion: string;
      angle: string;
    }>(
      tx,
      `SELECT m.client_id, m.kind, m.ratio, m.seconds, m.provider, m.model, m.status, m.reference_ids, s.asset_id AS source_asset,
              k.visual, k.motion, k.angle
       FROM creative_media m JOIN ad_creatives k ON k.id = m.creative_id LEFT JOIN creative_media s ON s.id = m.source_media_id
       WHERE m.id = $1 AND m.organization_id = $2 FOR UPDATE OF m`,
      [id, auth.organizationId],
    );
    if (!m) throw noRetry("O criativo foi removido ou você não tem mais acesso.");
    // Interrompida no meio de uma chamada paga: não repete sozinha para não cobrar duas vezes.
    if (m.status === "running")
      throw noRetry(
        "A geração foi interrompida no meio. Peça de novo se quiser; a IA pode ter cobrado esta tentativa.",
      );
    if (m.status !== "pending") return null;
    await assertWithinBudget(tx, m.client_id);
    const { brand } = await loadBrandProfile(tx, m.client_id);
    const run = await one<{ id: string }>(
      tx,
      `INSERT INTO ai_runs (organization_id, client_id, job_id, skill_id, skill_version, provider, model, is_demo, status, input_summary, created_by)
       VALUES ($1, $2, $3, $4, '1.0.0', $5, $6, $7, 'running', $8, $9) RETURNING id`,
      [
        auth.organizationId,
        m.client_id,
        job.id,
        `creative.${m.kind}`,
        m.provider,
        m.model,
        m.provider === DEMO_MODEL.provider,
        JSON.stringify({ ratio: m.ratio, seconds: m.seconds, references: m.reference_ids.length }),
        auth.userId,
      ],
    );
    await tx.query("UPDATE creative_media SET status = 'running', ai_run_id = $2 WHERE id = $1", [id, run.id]);
    return { ...m, brand, runId: run.id };
  });
  if (!loaded) return { skipped: true };
  const m = loaded;
  const isDemo = m.provider === DEMO_MODEL.provider;

  const started = Date.now();
  let result: MediaResult | null = null;
  let failure: unknown = null;
  try {
    result = await generate(auth, m);
  } catch (err) {
    failure = err;
  }
  const used = result?.usage ?? (failure as { usage?: TokenUsage } | null)?.usage ?? null;
  const code = failure instanceof IntegrationError ? failure.code : failure ? "unexpected" : null;
  const retry = failure instanceof IntegrationError && failure.retryable;
  // Em contexto de sistema: o que a IA cobrou fica registrado mesmo se a pessoa perder o acesso no meio.
  await withTx(systemCtx("creative.record_run"), async (tx) => {
    const price = used && !isDemo ? await currentPrice(tx, auth.organizationId, m.provider, m.model) : null;
    const cost = isDemo || !used ? 0 : price ? computeCostUsd(used, price) : null;
    await tx.query(
      `UPDATE ai_runs SET status = $2, input_tokens = $3, output_tokens = $4, cost_usd = $5, estimated_cost_usd = $5, price_id = $6, duration_ms = $7,
         error_code = $8, error_message = $9, finished_at = now() WHERE id = $1`,
      [
        m.runId,
        result ? "succeeded" : code === "refused" ? "refused" : "failed",
        used?.inputTokens ?? 0,
        used?.outputTokens ?? 0,
        cost,
        price?.id ?? null,
        Date.now() - started,
        code,
        failure ? String((failure as Error).message ?? failure).slice(0, 2000) : null,
      ],
    );
    // Falha passageira, sem cobrança: volta para a fila.
    if (retry) await tx.query("UPDATE creative_media SET status = 'pending' WHERE id = $1", [id]);
  });
  if (!result) {
    if (failure instanceof IntegrationError) throw failure;
    throw Object.assign(new Error((failure as Error)?.message ?? "Falha ao gerar"), {
      retryable: false,
      cause: failure,
    });
  }

  const video = m.kind === "video";
  let assetId: string;
  try {
    const saved = await uploadMedia(
      auth,
      m.client_id,
      {
        filename: `${m.angle} ${m.ratio.replace(":", "x")}.${video ? "mp4" : isDemo ? "png" : "jpg"}`,
        data: result.data,
      },
      {
        altText: m.angle.slice(0, 500),
        tags: ["criativo", isDemo ? "demonstração" : "feito com IA"],
        licenseNote: isDemo
          ? "Imagem de demonstração"
          : `${video ? "Vídeo gerado" : "Imagem gerada"} por IA (${m.model})`,
      },
      { maxMb: 200 },
    );
    assetId = saved.id;
  } catch (err) {
    // Já foi gerado e cobrado; repetir a tarefa cobraria outra vez.
    throw Object.assign(new Error(`Falha ao guardar o arquivo gerado: ${(err as Error).message}`), {
      retryable: false,
      cause: err,
    });
  }
  await withTx(systemCtx("creative.done"), (tx) =>
    tx.query(
      "UPDATE creative_media SET status = 'done', asset_id = $2, error = NULL, finished_at = now() WHERE id = $1",
      [id, assetId],
    ),
  );
  return { mediaId: id, assetId };
}

async function generate(
  auth: AuthContext,
  m: {
    kind: "image" | "video";
    ratio: Ratio;
    seconds: number | null;
    provider: string;
    model: string;
    reference_ids: string[];
    source_asset: string | null;
    visual: string;
    motion: string;
    brand: BrandProfile;
  },
): Promise<MediaResult> {
  if (m.provider === DEMO_MODEL.provider)
    return {
      data: demoImage(m.brand, m.ratio),
      usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
    };
  const { connections } = await loadAiSetup(auth.organizationId);
  const connection = connections.find((c) => c.id === m.provider);
  if (!connection)
    throw new IntegrationError("A IA escolhida não está mais conectada. Confira em Integrações.", false, {
      providerCode: "auth_failed",
    });
  const images: MediaImage[] = [];
  for (const assetId of m.kind === "video" ? [m.source_asset ?? ""] : m.reference_ids) {
    const file = await getMediaFile(auth, assetId).catch(() => null);
    if (!file)
      throw new IntegrationError("Uma das imagens usadas foi removida da biblioteca.", false, {
        providerCode: "source_missing",
      });
    images.push({ data: file.data, mimeType: file.mimeType });
  }
  const request = {
    apiKey: connection.apiKey,
    model: m.model,
    images,
    timeoutMs: m.kind === "video" ? VIDEO_TIMEOUT_MS : Math.min(env().AI_TIMEOUT_MS, VIDEO_TIMEOUT_MS),
    fetch: aiFetch(),
  };
  return m.kind === "video"
    ? generateVideo({ ...request, prompt: videoPrompt(m.visual, m.motion) }, m.seconds!)
    : generateImage(
        m.provider as ImageModel["provider"],
        { ...request, prompt: imagePrompt(m.visual, m.brand, images.length > 0) },
        m.ratio,
      );
}

/** Falha definitiva: aparece no criativo, na mesma transação que encerra a tarefa. */
export async function markCreativeMediaFailed(tx: Queryable, job: Job, message: string): Promise<void> {
  await tx.query(
    "UPDATE creative_media SET status = 'failed', error = $2, finished_at = now() WHERE id = $1 AND status IN ('pending', 'running')",
    [String(job.payload.mediaId ?? ""), message.slice(0, 2000)],
  );
  await tx.query(
    "UPDATE ai_runs SET status = 'failed', error_code = 'abandoned', finished_at = now() WHERE job_id = $1 AND status = 'running'",
    [job.id],
  );
}
