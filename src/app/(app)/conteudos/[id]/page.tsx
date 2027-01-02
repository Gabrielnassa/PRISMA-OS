import Link from "next/link";
import { InlineAction } from "@/components/inline-action";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { requireAuth } from "@/server/auth/next";
import { contentHistory, getContent, getVersionDocument } from "@/server/services/content";
import { getClient } from "@/server/services/clients";
import { listMedia } from "@/server/services/media";
import { providerStatus } from "@/server/ai/gateway";
import { can } from "@/server/authz/permissions";
import { NotFoundError } from "@/server/errors";
import { TEMPLATES, getTemplate } from "@/server/render/templates";
import { diffDocuments } from "@/server/content/compose";
import { FAMILY_LABELS } from "@/lib/brand";
import { ASPECTS, CHANNEL_LABELS, FORMAT_LABELS, OBJECTIVE_LABELS, type DocumentStyle } from "@/lib/content/document";
import {
  Alert,
  Badge,
  Card,
  CardHeader,
  Dot,
  LinkButton,
  PageHeader,
  buttonClass,
  formatDateTime,
  formatUsd,
} from "@/components/ui";
import { SourceBadge, StatusBadge } from "@/components/status";
import { Icon } from "@/components/icons";
import { ContentEditor } from "./editor";
import { GenerationStatus } from "./generation-status";
import { QualityPanel } from "./quality-panel";
import { AiReviewPanel, ApprovalPanel, CommentsPanel, RetryPanel } from "./review-panels";
import { captionOf, suggestTimes } from "@/server/services/best-time";
import { PublishForm } from "@/components/publish-form";
import { AssignmentForm } from "./assignment";
import { PeopleForm } from "@/components/people-shown";
import { getPeopleShown, peopleOptions, rightsText } from "@/server/services/appearances";
import { assignableMembers } from "@/server/services/tasks";
import { PublicationList } from "@/components/publication-list";
import {
  compatibility,
  listPublications,
  needsPublicUrl,
  publicUrlProblem,
  type PublicationKind,
} from "@/server/services/publications";
import { listAccounts, NETWORK_LABELS } from "@/server/services/social-accounts";
import { archiveAction, deleteContentAction, duplicateAction, restoreVersionAction } from "./actions";
import { AUDIT_LABELS } from "@/lib/audit-labels";
import { CopyButton } from "@/components/copy-button";

export const metadata: Metadata = { title: "Conteúdo" };

const ACTION_LABELS: Record<string, string> = {
  "content.created": "Conteúdo criado",
  "content.generated": "Peça gerada",
  "content.version_created": "Nova versão salva",
  "content.generation_retried": "Geração reenviada",
  "content.commented": "Comentário",
  "content.assigned": "Responsável ou prazo alterado",
  "content.duplicated": "Peça duplicada",
  "content.archived": "Arquivado",
  "content.exported": "Exportação da versão aprovada",
  "content.draft_downloaded": "Download de rascunho",
  "approval.requested": "Aprovação solicitada",
  "approval.approved": "Aprovado",
  "approval.rejected": "Reprovado",
  "ai.run_succeeded": "Execução de IA concluída",
  "ai.run_failed": "Execução de IA falhou",
};

/** Hoje em Brasília (AAAA-MM-DD). */
function todayBrasilia(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(new Date());
}

export default async function ContentPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ comparar?: string; com?: string }>;
}) {
  const auth = await requireAuth();
  const { id } = await params;
  const { comparar, com } = await searchParams;
  const detail = await getContent(auth, id).catch((err) => {
    if (err instanceof NotFoundError) notFound();
    throw err;
  });
  const [history, client, media] = await Promise.all([
    contentHistory(auth, id),
    getClient(auth, detail.clientId),
    listMedia(auth, { clientId: detail.clientId, imagesOnly: true, limit: 200 }),
  ]);
  const provider = await providerStatus(auth.organizationId, "quality.ai-review");
  const approvedVersion =
    detail.status === "approved" ? detail.versions.find((v) => v.id === detail.approvedVersionId) : undefined;
  const members = await assignableMembers(auth, detail.clientId);
  const [publications, accounts, people, partners, approvedDoc] = await Promise.all([
    listPublications(auth, { contentId: id }),
    approvedVersion && can(auth.role, "social.publish") ? listAccounts(auth, detail.clientId) : Promise.resolve([]),
    getPeopleShown(auth, detail.clientId, {
      contentId: id,
      versionId: detail.approvedVersionId ?? detail.versions[0]?.id ?? null,
    }),
    peopleOptions(auth, detail.clientId),
    approvedVersion && can(auth.role, "social.publish")
      ? getVersionDocument(auth, id, approvedVersion.id)
      : Promise.resolve(null),
  ]);
  const publish =
    approvedDoc && approvedVersion
      ? (() => {
          const kind: PublicationKind =
            detail.format === "carousel" && approvedDoc.document.slides.length > 1
              ? "carousel"
              : detail.format === "story"
                ? "story"
                : "image";
          const urlProblem = publicUrlProblem();
          return {
            versionNumber: approvedVersion.number,
            caption: captionOf(approvedDoc.document),
            accounts: accounts.map((a) => ({
              id: a.id,
              network: a.network,
              networkLabel: NETWORK_LABELS[a.network],
              label: a.username ? `@${a.username.replace(/^@/, "")}` : a.displayName,
              privacyOptions: Array.isArray(a.details.privacyOptions) ? (a.details.privacyOptions as string[]) : [],
              blocked:
                a.status !== "active"
                  ? "Conecte a conta de novo na aba Redes do cliente."
                  : (compatibility(a.network, kind, approvedDoc.document.aspect) ??
                    (needsPublicUrl(a.network, kind) && urlProblem
                      ? "Disponível depois de hospedar com domínio e HTTPS."
                      : null)),
            })),
          };
        })()
      : null;
  const mainNetwork = publish?.accounts.find((a) => !a.blocked)?.network;
  const suggestions = mainNetwork
    ? await suggestTimes(auth, {
        clientId: detail.clientId,
        network: mainNetwork,
        story: detail.format === "story",
        dueDate: detail.dueDate,
      })
    : [];
  const canEdit =
    can(auth.role, "content.edit") &&
    ["draft", "in_review", "awaiting_approval", "approved", "rejected", "failed"].includes(detail.status) &&
    Boolean(detail.current);
  const current = detail.current;
  const brandStyle: DocumentStyle = {
    colors: { ...client.brand.visual.colors },
    headingFont: client.brand.visual.headingFont,
    bodyFont: client.brand.visual.bodyFont,
    logoAssetId: client.brand.visual.logoAssetId,
    showLogo: true,
    handle: client.brand.channels.instagram,
  };

  let compare: null | {
    a: Awaited<ReturnType<typeof getVersionDocument>>;
    b: Awaited<ReturnType<typeof getVersionDocument>>;
    aId: string;
    bId: string;
    changes: string[];
  } = null;
  if (comparar && com) {
    try {
      const [a, b] = await Promise.all([getVersionDocument(auth, id, comparar), getVersionDocument(auth, id, com)]);
      compare = { a, b, aId: comparar, bId: com, changes: diffDocuments(a.document, b.document) };
    } catch {
      compare = null;
    }
  }

  return (
    <>
      <PageHeader
        eyebrow={
          <Link href={`/clientes/${detail.clientId}?aba=conteudos`} className="hover:underline">
            {detail.clientName}
          </Link>
        }
        title={detail.title}
        description={`${FORMAT_LABELS[detail.format]} · ${CHANNEL_LABELS[detail.channel]} · ${OBJECTIVE_LABELS[detail.objective]}${current ? ` · ${ASPECTS[current.document.aspect].label}` : ""}`}
        actions={
          <>
            <StatusBadge status={detail.status} />
            {current ? <Badge tone="neutral">v{current.number}</Badge> : null}
            {current ? <SourceBadge source={current.source} /> : null}
            {detail.approvedVersionId ? (
              <a href={`/api/contents/${id}/export?format=zip`} className={buttonClass("primary", "sm")}>
                <Icon.download /> Exportar aprovada (.zip)
              </a>
            ) : null}
            {current && current.id !== detail.approvedVersionId ? (
              <a
                href={`/api/contents/${id}/export?format=zip&version=${current.id}`}
                className={buttonClass("secondary", "sm")}
                title="Arquivo identificado como rascunho"
              >
                Baixar rascunho
              </a>
            ) : null}
            {current && (current.document.caption || current.document.hashtags.length) ? (
              <CopyButton
                text={[current.document.caption, current.document.hashtags.join(" ")].filter(Boolean).join("\n\n")}
                label="Copiar legenda"
              />
            ) : null}
            {current && can(auth.role, "content.create") ? (
              <InlineAction
                action={duplicateAction}
                fields={{ contentId: id }}
                label="Duplicar peça"
                pendingText="Duplicando..."
              />
            ) : null}
          </>
        }
      />

      {detail.status === "generating" ? (
        <div className="mb-6">
          <GenerationStatus contentId={id} />
        </div>
      ) : null}
      {detail.status === "failed" && !current ? (
        <div className="mb-6">
          <RetryPanel contentId={id} error={detail.lastError} canRetry={can(auth.role, "content.create")} />
        </div>
      ) : null}
      {current?.source === "demo" ? (
        <div className="mb-6">
          <Alert tone="warning" title="Rascunho de demonstração">
            Textos montados a partir do briefing, sem IA. Revise antes de enviar para aprovação.
          </Alert>
        </div>
      ) : null}
      {detail.status === "approved" && current?.id === detail.approvedVersionId ? (
        <div className="mb-6">
          <Alert tone="success" title="Versão aprovada">
            Downloads e publicações usam exatamente esta versão.
          </Alert>
        </div>
      ) : null}

      {current ? (
        canEdit ? (
          <ContentEditor
            contentId={id}
            baseVersionId={current.id}
            initialDocument={current.document}
            initialQuality={detail.quality}
            templates={TEMPLATES.map((t) => ({
              id: t.id,
              name: t.name,
              familyLabel: FAMILY_LABELS[t.family],
              formats: t.formats,
              aspects: t.aspects,
              image: t.image,
              fieldLimits: t.fieldLimits,
              capacity: t.capacity,
            }))}
            images={media.items.map((m) => ({ id: m.id, filename: m.filename }))}
            brandStyle={brandStyle}
            canEdit={canEdit}
          />
        ) : (
          <div className="grid gap-6 2xl:grid-cols-[minmax(0,1fr)_420px]">
            <Card>
              <CardHeader
                title={`Versão ${current.number}`}
                description={`Layout ${getTemplate(current.document.templateId).template.name}`}
              />
              <div className="grid grid-cols-2 gap-3 p-5 md:grid-cols-3">
                {current.document.slides.map((s, i) => (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    key={s.id}
                    src={`/api/contents/${id}/versions/${current.id}/slides/${i}`}
                    alt={`Lâmina ${i + 1}`}
                    className="w-full rounded-md border border-line"
                    loading="lazy"
                  />
                ))}
              </div>
              <div className="border-t border-line p-5 text-base">
                <div className="text-sm font-medium text-muted">Legenda</div>
                <p className="mt-1 whitespace-pre-wrap text-fg">{current.document.caption || "—"}</p>
                <p className="mt-2 text-accent">{current.document.hashtags.join(" ")}</p>
              </div>
            </Card>
            <QualityPanel report={detail.quality} />
          </div>
        )
      ) : null}

      <div className="mt-6 grid gap-6 xl:grid-cols-2">
        <div className="flex min-w-0 flex-col gap-6">
          <Card>
            <CardHeader
              title="Responsável e prazo"
              description={
                detail.dueDate &&
                !["approved", "published", "archived"].includes(detail.status) &&
                detail.dueDate < todayBrasilia()
                  ? "Prazo vencido"
                  : undefined
              }
            />
            <AssignmentForm
              contentId={id}
              members={members}
              assigneeId={detail.assignee?.id ?? null}
              dueDate={detail.dueDate}
              canEdit={can(auth.role, "content.edit")}
            />
          </Card>
          {partners.options.length ? (
            <Card>
              <CardHeader title="Quem aparece" description="Para conferir a autorização de uso antes de publicar" />
              {people.length ? (
                <ul className="divide-y divide-line">
                  {people.map((p) => (
                    <li
                      key={p.partnerId}
                      className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 px-5 py-2.5 text-base"
                    >
                      <Link href={`/parcerias/${p.partnerId}`} className="font-medium text-fg hover:underline">
                        {p.name}
                      </Link>
                      <Dot tone={p.problem ? "danger" : "success"}>
                        {p.problem ? p.problem.charAt(0).toUpperCase() + p.problem.slice(1) : "Autorização em vigor"}
                      </Dot>
                      {p.viaMedia ? <span className="text-sm text-muted">na foto ou no vídeo usado</span> : null}
                    </li>
                  ))}
                </ul>
              ) : null}
              {can(auth.role, "partners.manage") ? (
                <details className="border-t border-line px-5 py-3">
                  <summary className="cursor-pointer text-base text-accent hover:underline">Marcar pessoas</summary>
                  <div className="mt-3">
                    <PeopleForm
                      key={people.map((p) => p.partnerId).join()}
                      target={{ contentId: id }}
                      options={partners.options}
                      selected={people.filter((p) => !p.viaMedia).map((p) => p.partnerId)}
                    />
                  </div>
                </details>
              ) : null}
            </Card>
          ) : null}
          {current ? (
            <ApprovalPanel
              contentId={id}
              currentVersionId={current.id}
              currentVersionNumber={current.number}
              status={detail.status}
              qualityPassed={detail.quality?.passed ?? false}
              approvals={detail.approvals}
              canSubmit={can(auth.role, "content.submit")}
              canApprove={can(auth.role, "content.approve")}
              canShare={can(auth.role, "approval.share")}
            />
          ) : null}
          {publish ? (
            <Card>
              <CardHeader title="Publicar" description={`Versão ${publish.versionNumber}, a aprovada`} />
              <div className="p-5">
                <PublishForm
                  target={{ contentId: id }}
                  accounts={publish.accounts}
                  defaultCaption={publish.caption}
                  defaultTitle={detail.title}
                  isVideo={false}
                  suggestions={suggestions}
                  rights={rightsText(people)}
                />
              </div>
            </Card>
          ) : null}
          {publications.length ? (
            <Card>
              <CardHeader title="Publicações desta peça" />
              <PublicationList
                items={publications}
                showClient={false}
                showContent={false}
                canAct={can(auth.role, "social.publish")}
              />
            </Card>
          ) : null}
          <CommentsPanel contentId={id} comments={detail.comments} canComment={can(auth.role, "content.comment")} />
          {current && can(auth.role, "content.edit") ? (
            <AiReviewPanel contentId={id} enabled={provider.configured} />
          ) : null}
        </div>
        <div className="flex min-w-0 flex-col gap-6">
          <Card>
            <CardHeader title="Versões" />
            <ul className="divide-y divide-line">
              {detail.versions.map((v, i) => (
                <li key={v.id} className="flex flex-wrap items-center gap-2 px-5 py-2.5 text-base">
                  <span className="font-semibold text-fg">v{v.number}</span>
                  <SourceBadge source={v.source} />
                  {v.id === detail.approvedVersionId ? <Badge tone="success">Aprovada</Badge> : null}
                  {v.qualityPassed === false ? (
                    <Badge tone="danger">{v.criticalCount === 1 ? "1 crítico" : `${v.criticalCount} críticos`}</Badge>
                  ) : null}
                  <span className="min-w-0 flex-1 truncate text-sm text-muted">
                    {v.createdByName ?? "—"} · {formatDateTime(v.createdAt)}
                    {v.changeNote ? ` · ${v.changeNote}` : ""}
                  </span>
                  {detail.versions[i + 1] ? (
                    <Link
                      href={`/conteudos/${id}?comparar=${detail.versions[i + 1]!.id}&com=${v.id}#comparacao`}
                      className="text-sm text-accent hover:underline"
                    >
                      Comparar com v{detail.versions[i + 1]!.number}
                    </Link>
                  ) : null}
                  {canEdit && current && v.id !== current.id ? (
                    <InlineAction
                      action={restoreVersionAction}
                      fields={{ contentId: id, versionId: v.id, baseVersionId: current.id }}
                      label="Restaurar"
                      pendingText="Restaurando..."
                      confirmMessage={`Criar uma nova versão com o conteúdo da versão ${v.number}? A versão atual continua no histórico.`}
                    />
                  ) : null}
                </li>
              ))}
              {detail.versions.length === 0 ? (
                <li className="px-5 py-3 text-base text-muted">Nenhuma versão ainda.</li>
              ) : null}
            </ul>
          </Card>

          <Card>
            <CardHeader title="Briefing" />
            <dl className="space-y-3 p-5 text-base">
              <div>
                <dt className="text-sm text-muted">Briefing</dt>
                <dd className="mt-0.5 whitespace-pre-wrap text-fg">{detail.briefing.text}</dd>
              </div>
              {detail.briefing.keyMessages ? (
                <div>
                  <dt className="text-sm text-muted">Mensagens-chave</dt>
                  <dd className="mt-0.5 whitespace-pre-wrap text-fg">{detail.briefing.keyMessages}</dd>
                </div>
              ) : null}
              <div className="grid gap-3 sm:grid-cols-3">
                <div>
                  <dt className="text-sm text-muted">Público</dt>
                  <dd className="mt-0.5 text-fg">{detail.briefing.audience || "Perfil da marca"}</dd>
                </div>
                <div>
                  <dt className="text-sm text-muted">Oferta</dt>
                  <dd className="mt-0.5 text-fg">{detail.briefing.offer || "—"}</dd>
                </div>
                <div>
                  <dt className="text-sm text-muted">CTA</dt>
                  <dd className="mt-0.5 text-fg">{detail.briefing.cta || "—"}</dd>
                </div>
              </div>
            </dl>
          </Card>

          <Card>
            <CardHeader title="Histórico" />
            <ol className="max-h-96 divide-y divide-line overflow-y-auto">
              {history.map((h) => (
                <li key={h.id} className="px-5 py-2.5 text-base">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-fg">{ACTION_LABELS[h.action] ?? AUDIT_LABELS[h.action] ?? h.action}</span>
                    <span className="text-sm text-muted">
                      {h.actorName ?? (h.actorType === "worker" ? "worker" : "sistema")} · {formatDateTime(h.createdAt)}
                    </span>
                  </div>
                  {h.action === "content.version_created" &&
                  Array.isArray(h.metadata.changes) &&
                  h.metadata.changes.length ? (
                    <p className="mt-0.5 text-sm text-muted">
                      v{String(h.metadata.version)}: {(h.metadata.changes as string[]).slice(0, 8).join(", ")}
                    </p>
                  ) : null}
                  {h.action.startsWith("approval.") && h.metadata.note ? (
                    <p className="mt-0.5 text-sm text-muted">“{String(h.metadata.note)}”</p>
                  ) : null}
                </li>
              ))}
            </ol>
          </Card>

          {detail.aiRuns.length && can(auth.role, "costs.view") ? (
            <Card>
              <CardHeader title="Execuções de IA" />
              <ul className="divide-y divide-line text-base">
                {detail.aiRuns.map((r) => (
                  <li key={r.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-5 py-2.5">
                    <span className="font-mono text-sm text-fg">{r.skillId}</span>
                    <Dot
                      tone={
                        r.status === "succeeded"
                          ? "success"
                          : r.status === "running"
                            ? "info"
                            : r.status === "refused"
                              ? "warning"
                              : "danger"
                      }
                    >
                      {r.status === "succeeded"
                        ? "Concluída"
                        : r.status === "running"
                          ? "Em andamento"
                          : r.status === "refused"
                            ? "Recusada pela IA"
                            : "Falhou"}
                    </Dot>
                    {r.isDemo ? <Badge tone="warning">demo</Badge> : null}
                    <span className="tabular basis-full text-xs text-muted">
                      {r.model} ·{" "}
                      {r.isDemo ? "sem custo" : r.costUsd === null ? "tarifa não cadastrada" : formatUsd(r.costUsd, 4)}{" "}
                      · {formatDateTime(r.createdAt)}
                    </span>
                  </li>
                ))}
              </ul>
            </Card>
          ) : null}

          {can(auth.role, "content.archive") && detail.status !== "archived" && detail.status !== "generating" ? (
            <InlineAction
              action={archiveAction}
              fields={{ contentId: id }}
              label="Arquivar peça"
              tone="danger"
              className="text-right"
              confirmMessage="Arquivar esta peça? Ela sai das listas e os pedidos de aprovação pendentes são cancelados."
            />
          ) : null}
          {can(auth.role, "content.delete") && detail.status !== "generating" ? (
            <InlineAction
              action={deleteContentAction}
              fields={{ contentId: id }}
              label="Excluir definitivamente"
              pendingText="Excluindo..."
              tone="danger"
              className="text-right"
              confirmMessage="Excluir esta peça de vez? Versões, aprovações e comentários também serão apagados."
            />
          ) : null}
        </div>
      </div>

      {compare ? (
        <Card className="mt-6" id="comparacao">
          <CardHeader
            title={`Comparação: v${compare.a.number} → v${compare.b.number}`}
            description={compare.changes.length ? compare.changes.join(" · ") : "Sem diferenças."}
            actions={
              <LinkButton href={`/conteudos/${id}`} variant="ghost" size="sm">
                Fechar
              </LinkButton>
            }
          />
          <div className="grid gap-6 p-5 md:grid-cols-2">
            {[
              { v: compare.a, vid: compare.aId },
              { v: compare.b, vid: compare.bId },
            ].map(({ v, vid }) => (
              <div key={vid}>
                <div className="mb-2 text-base font-semibold text-fg">Versão {v.number}</div>
                <div className="grid grid-cols-2 gap-2">
                  {v.document.slides.map((s, i) => (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      key={s.id}
                      src={`/api/contents/${id}/versions/${vid}/slides/${i}`}
                      alt={`v${v.number} lâmina ${i + 1}`}
                      className="w-full rounded-md border border-line"
                      loading="lazy"
                    />
                  ))}
                </div>
                <p className="mt-2 text-sm whitespace-pre-wrap text-muted">{v.document.caption}</p>
              </div>
            ))}
          </div>
        </Card>
      ) : null}
    </>
  );
}
