import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { AutoRefresh } from "@/components/ads/auto-refresh";
import { AdLaunchList } from "@/components/ads/launch-list";
import { CopyButton } from "@/components/copy-button";
import { InlineAction } from "@/components/inline-action";
import { Alert, Badge, Dot, PageHeader, formatDateTime, formatRelative, formatUsd } from "@/components/ui";
import { CREATIVE_STATUS_LABELS, IMAGE_MODELS, LIBRARY_MODEL, RATIO_LABELS, VIDEO_MODEL } from "@/lib/creatives";
import { requireAuth } from "@/server/auth/next";
import { can } from "@/server/authz/permissions";
import { NotFoundError } from "@/server/errors";
import { getCreative, mediaOptions, type CreativeDetail, type CreativeMedia } from "@/server/services/creatives";
import { launchOptions, listAdLaunches } from "@/server/services/ads-launches";
import { listMedia } from "@/server/services/media";
import { decideCreativeAction, detachImageAction } from "../actions";
import { TextForm } from "./text-form";
import { UnsavedProvider, WhenSaved } from "./unsaved";
import { LaunchForm } from "./launch-form";
import { AttachForm, ImageForm, VideoForm } from "./media-forms";

export const metadata: Metadata = { title: "Criativo" };

const TONES = { draft: "neutral", approved: "success", discarded: "neutral" } as const;
const MODEL_LABELS: Record<string, string> = {
  ...Object.fromEntries(IMAGE_MODELS.map((m) => [m.model, m.label])),
  [VIDEO_MODEL.model]: VIDEO_MODEL.label,
  demo: "Demonstração",
  [LIBRARY_MODEL]: "Da biblioteca do cliente",
};

export default async function CreativePage({ params }: { params: Promise<{ id: string }> }) {
  const auth = await requireAuth();
  const { id } = await params;
  const k = await getCreative(auth, id).catch((err) => {
    if (err instanceof NotFoundError) notFound();
    throw err;
  });
  const draft = k.status === "draft";
  const canEdit = draft && can(auth.role, "content.edit");
  const canGenerate = draft && can(auth.role, "content.create");
  const canApprove = can(auth.role, "content.approve");
  const options = await mediaOptions(auth.organizationId);
  const photos =
    canGenerate || canEdit
      ? (await listMedia(auth, { clientId: k.clientId, imagesOnly: true, limit: 40 })).items.filter(
          (i) => i.kind !== "logo" && (i.mimeType === "image/jpeg" || i.mimeType === "image/png"),
        )
      : [];
  const vertical = k.media.filter((m) => m.kind === "image" && m.ratio === "9:16" && m.status === "done" && m.assetId);
  const launches = can(auth.role, "ads.view") ? await listAdLaunches(auth, { creativeId: k.id }) : [];
  const launch =
    k.status === "approved" && !k.isDemo && can(auth.role, "ads.manage") ? await launchOptions(auth, k.id) : null;
  const working =
    k.media.some((m) => m.status === "pending" || m.status === "running") ||
    launches.some((l) => l.status === "running");
  return (
    <UnsavedProvider>
      <PageHeader
        eyebrow={
          <Link href="/criativos" className="hover:text-fg">
            Criativos
          </Link>
        }
        title={k.angle}
        actions={<Decision creative={k} canApprove={canApprove} canEdit={can(auth.role, "content.edit")} />}
      />
      {working ? <AutoRefresh seconds={6} /> : null}
      <p className="mb-5 flex flex-wrap items-center gap-x-3 gap-y-1 text-base text-muted">
        <Dot tone={TONES[k.status]}>{CREATIVE_STATUS_LABELS[k.status]}</Dot>
        <Link href={`/clientes/${k.clientId}`} className="text-fg hover:underline">
          {k.clientName}
        </Link>
        {k.campaignId ? (
          <Link href={`/campanhas/${k.campaignId}`} className="hover:text-fg hover:underline">
            {k.campaignName}
          </Link>
        ) : null}
        <span title={formatDateTime(k.createdAt)}>
          Criado {formatRelative(k.createdAt)}
          {k.createdByName ? ` por ${k.createdByName}` : ""}
        </span>
        {k.decidedAt ? (
          <span title={formatDateTime(k.decidedAt)}>
            {CREATIVE_STATUS_LABELS[k.status]} {formatRelative(k.decidedAt)}
            {k.decidedByName ? ` por ${k.decidedByName}` : ""}
          </span>
        ) : null}
        {k.isDemo ? <Badge tone="warning">Demonstração</Badge> : null}
      </p>
      {k.toCheck.length ? (
        <div className="mb-5">
          <Alert tone="warning" title="Confira antes de aprovar">
            {k.toCheck.length === 1 ? "Este número não está" : "Estes números não estão"} no perfil do cliente nem no
            pedido: {k.toCheck.join(", ")}.
          </Alert>
        </div>
      ) : null}

      <div className="grid items-start gap-x-10 gap-y-10 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <section aria-labelledby="texto" className="min-w-0">
          <h2 id="texto" className="mb-1 text-base font-semibold text-fg">
            Texto do anúncio
          </h2>
          {k.hypothesis ? <p className="mb-4 max-w-prose text-base text-muted">O que testa: {k.hypothesis}</p> : null}
          {canEdit ? <TextForm key={k.id} creative={k} /> : <TextView creative={k} />}
          {k.siblings.length ? (
            <div className="mt-8">
              <h2 className="mb-1 text-base font-semibold text-fg">Outras variações do pedido</h2>
              <ul className="divide-y divide-line border-y border-line">
                {k.siblings.map((s) => (
                  <li key={s.id} className="flex items-center justify-between gap-3 py-2 text-base">
                    <Link href={`/criativos/${s.id}`} className="min-w-0 truncate text-fg hover:underline">
                      {s.angle}
                    </Link>
                    <Dot tone={TONES[s.status]}>{CREATIVE_STATUS_LABELS[s.status]}</Dot>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </section>

        <section aria-labelledby="arquivos" className="min-w-0">
          <h2 id="arquivos" className="mb-3 text-base font-semibold text-fg">
            Imagens e vídeos
          </h2>
          {canEdit ? (
            <AttachForm
              creativeId={k.id}
              clientId={k.clientId}
              photos={photos
                .filter((p) => !k.media.some((m) => m.assetId === p.id))
                .map((p) => ({ id: p.id, label: p.altText || p.filename }))}
            />
          ) : null}
          {canGenerate ? (
            <div className="mb-6 flex flex-col gap-6">
              <ImageForm
                creativeId={k.id}
                models={options.images}
                isDemo={options.isDemo}
                photos={photos.map((p) => ({ id: p.id, label: p.altText || p.filename }))}
              />
              {options.isDemo ? null : (
                <VideoForm
                  creativeId={k.id}
                  ready={options.video}
                  sources={vertical.map((m, i) => ({
                    id: m.id,
                    label: `${i === 0 ? "A mais nova" : "Imagem"}, ${formatDateTime(m.createdAt)}`,
                  }))}
                />
              )}
            </div>
          ) : null}
          {k.media.length ? (
            <ul className="grid gap-x-4 gap-y-6 sm:grid-cols-2">
              {k.media.map((m) => (
                <MediaItem
                  key={m.id}
                  media={m}
                  alt={k.visual}
                  creativeId={canEdit && m.model === LIBRARY_MODEL ? k.id : undefined}
                />
              ))}
            </ul>
          ) : canGenerate ? null : (
            <p className="text-base text-muted">Nenhum arquivo.</p>
          )}
        </section>
      </div>
      {launch || launches.length ? (
        <section aria-labelledby="meta" className="mt-10">
          <h2 id="meta" className="mb-3 text-base font-semibold text-fg">
            Anúncio na Meta
          </h2>
          {launches.length ? (
            <div className="mb-6">
              <AdLaunchList items={launches} canApprove={can(auth.role, "ads.approve")} />
            </div>
          ) : null}
          {launch?.models.length && launch.files.length ? (
            <LaunchForm creativeId={k.id} name={k.angle} options={launch} canApply={can(auth.role, "ads.approve")} />
          ) : launch ? (
            <p className="max-w-prose text-base text-muted">
              {launch.models.length
                ? "Gere ou envie uma imagem em JPG ou PNG, ou um vídeo em MP4, para levar este criativo à Meta."
                : "Para levar este criativo à Meta, o cliente precisa de uma conta de anúncios ligada em Campanhas, com pelo menos um anúncio que sirva de modelo."}
            </p>
          ) : null}
        </section>
      ) : null}
    </UnsavedProvider>
  );
}

function Decision({
  creative: k,
  canApprove,
  canEdit,
}: {
  creative: CreativeDetail;
  canApprove: boolean;
  canEdit: boolean;
}) {
  const reopen = k.status === "approved" ? canApprove : k.status === "discarded" && (canApprove || canEdit);
  if (reopen)
    return (
      <InlineAction action={decideCreativeAction} fields={{ id: k.id, status: "draft" }} label="Reabrir" asButton />
    );
  if (k.status !== "draft") return null;
  return (
    <div className="flex items-start gap-2">
      {canApprove || canEdit ? (
        <InlineAction
          action={decideCreativeAction}
          fields={{ id: k.id, status: "discarded" }}
          label="Descartar"
          tone="danger"
          asButton
        />
      ) : null}
      {canApprove ? (
        <WhenSaved>
          <InlineAction
            action={decideCreativeAction}
            fields={{ id: k.id, status: "approved" }}
            label="Aprovar"
            asButton
            confirmMessage={
              k.toCheck.length
                ? `Aprovar com ${k.toCheck.join(", ")}? Confirme que o cliente pratica esses números.`
                : undefined
            }
          />
        </WhenSaved>
      ) : null}
    </div>
  );
}

function TextView({ creative: k }: { creative: CreativeDetail }) {
  const parts = [
    ["Texto principal", k.primaryText],
    ["Título", k.headline],
    ["Descrição", k.description],
  ].filter(([, v]) => v) as Array<[string, string]>;
  return (
    <dl className="divide-y divide-line border-y border-line">
      {parts.map(([label, value]) => (
        <div key={label} className="flex items-start justify-between gap-4 py-3">
          <div className="min-w-0">
            <dt className="text-sm text-muted">{label}</dt>
            <dd className="text-base whitespace-pre-line text-fg">{value}</dd>
          </div>
          <CopyButton text={value} className="shrink-0" />
        </div>
      ))}
    </dl>
  );
}

function MediaItem({
  media: m,
  alt,
  creativeId,
}: {
  media: CreativeMedia;
  alt: string;
  /** Presente quando a imagem pode ser retirada. */
  creativeId?: string;
}) {
  const name = m.kind === "video" ? `Vídeo de ${m.seconds} segundos` : RATIO_LABELS[m.ratio];
  const url = m.assetId ? `/api/media/${m.assetId}` : null;
  return (
    <li className="min-w-0 text-base">
      <div className="flex min-h-40 items-center justify-center overflow-hidden rounded-md border border-line bg-surface">
        {url && m.kind === "video" ? (
          <video src={url} controls playsInline preload="metadata" aria-label={name} className="max-h-96 w-full" />
        ) : url ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={url} alt={alt} loading="lazy" className="max-h-96 w-full object-contain" />
        ) : m.status === "failed" ? (
          <p role="alert" className="p-4 text-danger">
            {m.error ?? "A geração falhou."}
          </p>
        ) : m.status === "done" ? (
          <p className="p-4 text-muted">Arquivo removido da biblioteca.</p>
        ) : (
          <p className="flex items-center gap-2 p-4 text-muted">
            <span
              aria-hidden
              className="size-3.5 animate-spin rounded-full border-[1.5px] border-current border-t-transparent"
            />
            {m.status === "pending" ? "Na fila" : "Gerando"}
          </p>
        )}
      </div>
      <div className="mt-2 flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="font-medium text-fg">{name}</p>
          <p className="text-sm text-muted">
            {MODEL_LABELS[m.model] ?? m.model}
            {m.costUsd ? `, ${formatUsd(m.costUsd)}` : ""}
          </p>
        </div>
        <div className="flex shrink-0 items-start gap-3">
          {creativeId ? (
            <InlineAction action={detachImageAction} fields={{ id: creativeId, mediaId: m.id }} label="Tirar" />
          ) : null}
          {url ? (
            <a href={`${url}?download=1`} className="text-sm text-accent hover:underline">
              Baixar<span className="sr-only"> {name}</span>
            </a>
          ) : null}
        </div>
      </div>
    </li>
  );
}
