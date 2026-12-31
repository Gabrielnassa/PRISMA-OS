import Link from "next/link";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { requireAuth } from "@/server/auth/next";
import { can } from "@/server/authz/permissions";
import { NotFoundError } from "@/server/errors";
import { getLead, type LeadDetail, type LeadEvent } from "@/server/services/leads";
import { assignableMembers } from "@/server/services/tasks";
import { InlineAction } from "@/components/inline-action";
import { Alert, Card, CardHeader, Dot, PageHeader, formatDateTime } from "@/components/ui";
import { SOURCE_LABELS } from "@/lib/leads/sources";
import { STAGE_LABELS } from "@/lib/leads/stages";
import { anonymizeLeadAction, deleteLeadAction } from "../actions";
import { daysSince, formatDays, formatMoney, STAGE_TONES } from "../format";
import { EditLeadForm } from "../lead-form";
import { StageSelect } from "../stage-select";

export const metadata: Metadata = { title: "Lead" };

const ENTRY_LABELS = { manual: "Cadastro manual", import: "Importação de CSV", form: "Formulário" } as const;
const FIELD_LABELS: Record<string, string> = {
  name: "nome",
  email: "e-mail",
  phone: "telefone",
  source: "origem",
  campaign: "campanha",
  value: "valor",
  ownerId: "responsável",
  notes: "observações",
};

function eventText(e: LeadEvent): string {
  switch (e.kind) {
    case "created":
      return `Entrou como ${STAGE_LABELS[e.toStage ?? "lead"]}`;
    case "stage":
      return `${STAGE_LABELS[e.fromStage ?? "lead"]} → ${STAGE_LABELS[e.toStage ?? "lead"]}`;
    case "updated":
      return `Alterou ${e.fields.map((f) => FIELD_LABELS[f] ?? f).join(", ")}`;
    case "resubmitted":
      return "Enviou o formulário de novo";
    case "anonymized":
      return "Dados pessoais apagados";
  }
}

function Facts({ rows }: { rows: Array<[string, React.ReactNode]> }) {
  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-1.5 p-4 text-base">
      {rows.map(([k, v]) => (
        <div key={k} className="contents">
          <dt className="text-muted">{k}</dt>
          <dd className="min-w-0 break-words text-fg">{v || "—"}</dd>
        </div>
      ))}
    </dl>
  );
}

/** Tempo que o lead ficou em cada etapa já concluída. */
function stageTimesOf(l: LeadDetail): Array<[string, string]> {
  const steps: Array<[string, string | null]> = [
    ["Lead", l.receivedAt],
    ["MQL", l.mqlAt],
    ["SQL", l.sqlAt],
    ["Cliente", l.customerAt],
  ];
  const reached = steps.filter((s): s is [string, string] => s[1] !== null);
  return reached.map(([label, at], i) => {
    const next = reached[i + 1]?.[1] ?? l.lostAt;
    const spent = next
      ? `${formatDays((new Date(next).getTime() - new Date(at).getTime()) / 86_400_000)} até a próxima`
      : label === "Cliente"
        ? ""
        : `há ${formatDays(daysSince(at))}`;
    return [label, [formatDateTime(at), spent].filter(Boolean).join(" · ")];
  });
}

export default async function LeadPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ novo?: string }>;
}) {
  const auth = await requireAuth();
  const [{ id }, { novo }] = await Promise.all([params, searchParams]);
  const lead = await getLead(auth, id).catch((err) => {
    if (err instanceof NotFoundError) notFound();
    throw err;
  });
  const editable = can(auth.role, "leads.manage") && !lead.anonymized;
  const remove = can(auth.role, "leads.delete");
  const owners = editable ? await assignableMembers(auth, lead.clientId) : [];
  const utm = Object.entries(lead.utm).filter(([, v]) => v);
  return (
    <>
      <PageHeader
        eyebrow={
          <Link href={`/leads?cliente=${lead.clientId}`} className="hover:text-fg">
            Leads / {lead.clientName}
          </Link>
        }
        title={lead.name}
        actions={
          editable ? (
            <StageSelect leadId={lead.id} name={lead.name} stage={lead.stage} />
          ) : (
            <Dot tone={STAGE_TONES[lead.stage]}>{STAGE_LABELS[lead.stage]}</Dot>
          )
        }
      />
      {novo === "1" ? (
        <div className="mb-4">
          <Alert tone="success" title="Lead cadastrado" />
        </div>
      ) : null}
      {lead.stage === "perdido" && lead.lostReason ? (
        <div className="mb-4">
          <Alert title="Perdido">{lead.lostReason}</Alert>
        </div>
      ) : null}
      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <Card>
          <CardHeader title="Dados" />
          {editable ? (
            <EditLeadForm
              leadId={lead.id}
              owners={owners}
              values={{
                name: lead.name,
                email: lead.email ?? "",
                phone: lead.phone ?? "",
                source: lead.source,
                campaign: lead.campaign,
                value: lead.value,
                ownerId: lead.ownerId,
                notes: lead.notes,
              }}
            />
          ) : (
            <>
              <Facts
                rows={[
                  ["E-mail", lead.email],
                  ["Telefone", lead.phone],
                  ["Origem", SOURCE_LABELS[lead.source]],
                  ["Campanha", lead.campaign],
                  ["Valor", formatMoney(lead.value)],
                  ["Responsável", lead.ownerName],
                  ...(lead.contactMasked ? [] : [["Observações", lead.notes] as [string, string]]),
                ]}
              />
              {lead.contactMasked && !lead.anonymized ? (
                <p className="border-t border-line px-4 py-3 text-sm text-muted">
                  Seu papel não mostra o contato completo.
                </p>
              ) : null}
            </>
          )}
        </Card>
        <div className="flex min-w-0 flex-col gap-6">
          <Card>
            <CardHeader title="Etapas" />
            <Facts rows={stageTimesOf(lead)} />
          </Card>
          <Card>
            <CardHeader title="Entrada" />
            <Facts
              rows={[
                ["Como", ENTRY_LABELS[lead.entry]],
                [
                  "Página",
                  lead.landingPage ? (
                    <Link key="lp" href={`/leads/paginas/${lead.landingPage.id}`} className="hover:underline">
                      {lead.landingPage.name}
                    </Link>
                  ) : null,
                ],
                ["Botão (CTA)", lead.ctaText],
                ...utm.map(([k, v]) => [`utm_${k}`, v] as [string, string]),
              ]}
            />
          </Card>
          <Card>
            <CardHeader title="Privacidade" />
            <Facts
              rows={[
                ["Autorização", lead.consentText || "Sem registro"],
                ["Quando", lead.consentAt ? formatDateTime(lead.consentAt) : ""],
              ]}
            />
            {remove ? (
              <div className="flex flex-wrap items-center gap-x-5 gap-y-2 border-t border-line px-4 py-3">
                {lead.anonymized ? null : (
                  <InlineAction
                    action={anonymizeLeadAction}
                    fields={{ leadId: lead.id }}
                    label="Anonimizar"
                    tone="danger"
                    confirmMessage="Apagar nome, contato, observações e autorização deste lead? Etapas, origem e valor ficam para as métricas. Não dá para desfazer."
                  />
                )}
                <InlineAction
                  action={deleteLeadAction}
                  fields={{ leadId: lead.id }}
                  label="Excluir"
                  tone="danger"
                  confirmMessage="Excluir este lead e todo o histórico dele? Ele também sai das métricas. Não dá para desfazer."
                />
              </div>
            ) : null}
          </Card>
          <Card>
            <CardHeader title="Histórico" />
            <ol className="divide-y divide-line">
              {lead.events.map((e) => (
                <li key={e.id} className="flex flex-wrap items-baseline justify-between gap-x-4 px-4 py-2 text-base">
                  <span className="text-fg">{eventText(e)}</span>
                  <span className="tabular text-sm text-muted">
                    {e.actorName ? `${e.actorName} · ` : ""}
                    {formatDateTime(e.createdAt)}
                  </span>
                </li>
              ))}
            </ol>
          </Card>
        </div>
      </div>
    </>
  );
}
