import Link from "next/link";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { requireAuth } from "@/server/auth/next";
import { can } from "@/server/authz/permissions";
import { NotFoundError } from "@/server/errors";
import { listMedia } from "@/server/services/media";
import { partnerAppearances } from "@/server/services/appearances";
import { getPartner, type PartnerAuthorization, type PartnerDetail } from "@/server/services/partners";
import { InlineAction } from "@/components/inline-action";
import { Card, CardHeader, Dot, PageHeader } from "@/components/ui";
import { shortDate } from "@/lib/ads/dates";
import {
  AUTHORIZATION_LABELS,
  AUTHORIZATION_TONES,
  CHANNEL_LABELS,
  expiryText,
  KIND_LABELS,
  PARTNER_STAGE_LABELS,
  PARTNER_STAGE_TONES,
} from "@/lib/partners";
import { closeAuthorizationAction, deletePartnerAction, removeDeliveryAction } from "../actions";
import { AuthorizationForm, DeliveryForm, EditPartnerForm, PartnerStageSelect } from "../forms";

export const metadata: Metadata = { title: "Parceria" };

const fullDate = (d: string) => `${shortDate(d)}/${d.slice(0, 4)}`;

function ReadOnly({ p }: { p: PartnerDetail }) {
  const rows: Array<[string, React.ReactNode]> = [
    ["Tipo", KIND_LABELS[p.kind]],
    [p.kind === "press" ? "Veículo" : "Perfil", p.handle],
    ["Assunto", p.topic],
    ["Público", p.audience?.toLocaleString("pt-BR")],
    ["E-mail", p.email],
    ["Telefone", p.phone],
    ["Próximo passo", [p.nextStep, p.nextStepOn ? fullDate(p.nextStepOn) : ""].filter(Boolean).join(", ")],
  ];
  return (
    <>
      <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-1.5 p-4 text-base">
        {rows.map(([k, v]) => (
          <div key={k} className="contents">
            <dt className="text-muted">{k}</dt>
            <dd className="min-w-0 break-words text-fg">{v || "—"}</dd>
          </div>
        ))}
      </dl>
      {p.contactMasked ? (
        <p className="border-t border-line px-4 py-3 text-sm text-muted">Seu papel não mostra o contato completo.</p>
      ) : null}
    </>
  );
}

function Authorization({ a, today, manage }: { a: PartnerAuthorization; today: string; manage: boolean }) {
  const open = a.state !== "retirado" && a.state !== "revogada";
  return (
    <li className="flex flex-col gap-1 px-4 py-3 text-base">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <span className="font-medium break-words text-fg">{a.subject}</span>
        <Dot tone={AUTHORIZATION_TONES[a.state]}>{AUTHORIZATION_LABELS[a.state]}</Dot>
      </div>
      <p className="text-muted">
        {a.channels.map((c) => CHANNEL_LABELS[c]).join(", ")}. De {fullDate(a.startsOn)}
        {a.endsOn ? ` a ${fullDate(a.endsOn)}` : ", sem data de fim"}
        {a.endsOn && open ? ` (${expiryText(a.endsOn, today)})` : ""}.
      </p>
      <p className="break-words text-muted">
        Prova:{" "}
        {a.proof ? (
          a.proof.removed ? (
            <span className="text-danger">{a.proof.filename}, removido da Mídia</span>
          ) : (
            <a
              href={`/api/media/${a.proof.mediaId}`}
              target="_blank"
              rel="noopener"
              className="text-accent hover:underline"
            >
              {a.proof.filename}
            </a>
          )
        ) : null}
        {a.proof && a.proofNote ? ". " : ""}
        {a.proofNote}
      </p>
      {a.state === "vencida" ? (
        <p className="text-danger">Tire o conteúdo do ar ou registre uma autorização nova antes de continuar usando.</p>
      ) : null}
      {manage && open ? (
        <div className="mt-1 flex flex-wrap gap-x-5 gap-y-1">
          <InlineAction
            action={closeAuthorizationAction}
            fields={{ authorizationId: a.id, reason: "retirado" }}
            label="O conteúdo saiu do ar"
            confirmMessage="Encerrar esta autorização? Ela fica no histórico como encerrada."
          />
          <InlineAction
            action={closeAuthorizationAction}
            fields={{ authorizationId: a.id, reason: "revogada" }}
            label="A pessoa revogou"
            tone="danger"
            confirmMessage="Marcar como revogada? Tire o conteúdo do ar em todos os lugares."
          />
        </div>
      ) : null}
    </li>
  );
}

export default async function PartnerPage({ params }: { params: Promise<{ id: string }> }) {
  const auth = await requireAuth();
  const { id } = await params;
  const p = await getPartner(auth, id).catch((err) => {
    if (err instanceof NotFoundError) notFound();
    throw err;
  });
  const manage = can(auth.role, "partners.manage");
  const media = manage ? (await listMedia(auth, { clientId: p.clientId, limit: 200 })).items : [];
  const appearances = await partnerAppearances(auth, id);
  const documents = media
    .filter((m) => m.mimeType === "application/pdf" || (m.kind !== "logo" && m.mimeType.startsWith("image/")))
    .sort((a, b) => Number(b.kind === "document") - Number(a.kind === "document"))
    .map((m) => ({ id: m.id, filename: m.filename }));
  return (
    <>
      <PageHeader
        eyebrow={
          <Link href={`/parcerias?cliente=${p.clientId}`} className="hover:text-fg">
            Parcerias / {p.clientName}
          </Link>
        }
        title={p.name}
        actions={
          manage ? (
            <PartnerStageSelect partnerId={p.id} name={p.name} stage={p.stage} />
          ) : (
            <Dot tone={PARTNER_STAGE_TONES[p.stage]}>{PARTNER_STAGE_LABELS[p.stage]}</Dot>
          )
        }
      />
      <div className="grid items-start gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader
            title="Dados"
            actions={
              p.profileUrl ? (
                <a
                  href={p.profileUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-sm text-accent hover:underline"
                >
                  {p.kind === "press" ? "Abrir site" : "Abrir perfil"}
                </a>
              ) : null
            }
          />
          {manage ? (
            <EditPartnerForm partnerId={p.id} values={{ ...p, email: p.email ?? "", phone: p.phone ?? "" }} />
          ) : (
            <ReadOnly p={p} />
          )}
          {can(auth.role, "partners.delete") ? (
            <div className="border-t border-line px-4 py-3">
              <InlineAction
                action={deletePartnerAction}
                fields={{ partnerId: p.id }}
                label="Excluir parceria"
                tone="danger"
                confirmMessage={`Excluir ${p.name}? As autorizações e entregas registradas também são apagadas.`}
              />
            </div>
          ) : null}
        </Card>
        <div className="flex min-w-0 flex-col gap-6">
          <Card>
            <CardHeader title="Autorizações de uso" description="O que pode ser usado, onde, até quando e a prova" />
            {p.authorizations.length ? (
              <ul className="divide-y divide-line">
                {p.authorizations.map((a) => (
                  <Authorization key={a.id} a={a} today={p.today} manage={manage} />
                ))}
              </ul>
            ) : (
              <p className="px-4 py-3 text-base text-muted">
                {p.kind === "press"
                  ? "Nenhuma registrada. Só é preciso para reproduzir a matéria ou a foto fora do veículo."
                  : "Nenhuma autorização registrada. Sem ela, não use a imagem nem o conteúdo da pessoa."}
              </p>
            )}
            {manage ? (
              <details className="border-t border-line px-4 py-3">
                <summary className="cursor-pointer text-base text-accent hover:underline">
                  Registrar autorização
                </summary>
                <div className="mt-4">
                  <AuthorizationForm partnerId={p.id} today={p.today} documents={documents} />
                </div>
              </details>
            ) : null}
          </Card>
          {appearances.length ? (
            <Card>
              <CardHeader title="Onde aparece" description="Peças e arquivos marcados com esta pessoa" />
              <ul className="divide-y divide-line">
                {appearances.map((a) => (
                  <li
                    key={a.id}
                    className="flex flex-wrap items-baseline justify-between gap-x-4 px-4 py-2.5 text-base"
                  >
                    {a.href.startsWith("/api/") ? (
                      <a href={a.href} target="_blank" className="min-w-0 truncate text-fg hover:underline">
                        {a.title}
                      </a>
                    ) : (
                      <Link href={a.href} className="min-w-0 truncate text-fg hover:underline">
                        {a.title}
                      </Link>
                    )}
                    {a.live ? <span className="text-sm text-muted">no ar</span> : null}
                  </li>
                ))}
              </ul>
            </Card>
          ) : null}
          <Card>
            <CardHeader title={p.kind === "press" ? "Matérias publicadas" : "Entregas"} />
            {p.delivered.length ? (
              <ul className="divide-y divide-line">
                {p.delivered.map((d) => (
                  <li key={d.id} className="flex flex-wrap items-baseline gap-x-4 gap-y-1 px-4 py-3 text-base">
                    <span className="min-w-0 break-words text-fg">
                      {d.url ? (
                        <a
                          href={d.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-accent hover:underline"
                        >
                          {d.title}
                        </a>
                      ) : (
                        d.title
                      )}
                    </span>
                    <span className="text-sm text-muted">{fullDate(d.deliveredOn)}</span>
                    {manage ? (
                      <InlineAction
                        action={removeDeliveryAction}
                        fields={{ deliveryId: d.id }}
                        label="Remover"
                        className="ml-auto"
                        confirmMessage={`Remover “${d.title}”?`}
                      />
                    ) : null}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="px-4 py-3 text-base text-muted">Nada registrado ainda.</p>
            )}
            {manage ? (
              <details className="border-t border-line px-4 py-3">
                <summary className="cursor-pointer text-base text-accent hover:underline">Registrar entrega</summary>
                <div className="mt-4">
                  <DeliveryForm partnerId={p.id} today={p.today} />
                </div>
              </details>
            ) : null}
          </Card>
        </div>
      </div>
    </>
  );
}
