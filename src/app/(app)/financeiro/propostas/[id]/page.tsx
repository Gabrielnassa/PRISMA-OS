import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { requireAuth } from "@/server/auth/next";
import { can } from "@/server/authz/permissions";
import { NotFoundError } from "@/server/errors";
import { listClients } from "@/server/services/clients";
import { getProposal } from "@/server/services/proposals";
import { InlineAction } from "@/components/inline-action";
import { Dot, EmptyState, LinkButton, PageHeader, formatDateTime } from "@/components/ui";
import { dateInTimeZone } from "@/lib/ads/dates";
import { formatBrl } from "@/lib/finance";
import { monthlyTotal, onceTotal, PROPOSAL_LABELS, PROPOSAL_TONES, proposalState } from "@/lib/proposal";
import { AGENCY_TIME_ZONE } from "@/lib/schedule-time";
import { contractProposalAction, deleteProposalAction, reopenProposalAction } from "../actions";
import { ProposalForm, SendProposal } from "../form";

export const metadata: Metadata = { title: "Proposta" };

export default async function ProposalPage({ params }: { params: Promise<{ id: string }> }) {
  const auth = await requireAuth();
  if (!can(auth.role, "finance.manage"))
    return <EmptyState title="Acesso restrito" description="O financeiro fica visível para administradores." />;
  const { id } = await params;
  const [p, clients] = await Promise.all([
    getProposal(auth, id).catch((err) => {
      if (err instanceof NotFoundError) notFound();
      throw err;
    }),
    listClients(auth),
  ]);
  const state = proposalState(p, dateInTimeZone(new Date(), AGENCY_TIME_ZONE));
  const monthly = monthlyTotal(p.content.items);
  const once = onceTotal(p.content.items);
  return (
    <>
      <PageHeader
        eyebrow={
          <Link href="/financeiro/propostas" className="hover:text-fg">
            Propostas
          </Link>
        }
        title={p.clientName}
        description={[monthly ? `${formatBrl(monthly)} por mês` : "", once ? `${formatBrl(once)} uma vez` : ""]
          .filter(Boolean)
          .join(" e ")}
        actions={
          <LinkButton href={`/propostas/${p.id}`} variant="secondary">
            Ver documento
          </LinkButton>
        }
      />
      <section aria-label="Situação" className="mb-8 flex flex-col gap-4 border-y border-line py-4 text-base">
        <div>
          <Dot tone={PROPOSAL_TONES[state]} className="font-medium">
            {PROPOSAL_LABELS[state]}
          </Dot>
          <p className="mt-1 text-muted">
            {state === "draft"
              ? "Salve o texto e confira o documento antes de gerar o link. Depois do link, o texto fica travado."
              : state === "sent"
                ? p.openedAt
                  ? `O cliente abriu em ${formatDateTime(p.openedAt)}.`
                  : "O cliente ainda não abriu o link."
                : state === "expired"
                  ? "Volte para rascunho para escolher outra data."
                  : `${p.decidedName}, em ${formatDateTime(p.decidedAt!)}.${p.declineNote ? ` Motivo: ${p.declineNote}` : ""}`}
          </p>
        </div>
        {state === "draft" || state === "sent" ? (
          <SendProposal id={p.id} clientName={p.clientName} again={state === "sent"} />
        ) : null}
        {state === "accepted" ? (
          p.contractedAt ? (
            <p>
              <Link href={`/financeiro/contratos?cliente=${p.clientId ?? ""}`} className="text-accent underline">
                Ver o contrato no Financeiro
              </Link>
            </p>
          ) : (
            <div className="flex flex-col items-start gap-2">
              <p className="text-muted">
                {p.clientId
                  ? "Cria a mensalidade e as cobranças. Se este cliente já tem contrato, os valores novos entram no lugar."
                  : "Cadastra o cliente e cria a mensalidade e as cobranças."}
              </p>
              <InlineAction
                action={contractProposalAction}
                fields={{ id: p.id }}
                label="Criar contrato"
                pendingText="Criando..."
                asButton
              />
            </div>
          )
        ) : (
          <div className="flex flex-wrap gap-5">
            {state !== "draft" ? (
              <InlineAction
                action={reopenProposalAction}
                fields={{ id: p.id }}
                label="Voltar para rascunho"
                confirmMessage="Voltar para rascunho? O link que o cliente recebeu para de abrir."
              />
            ) : null}
            <InlineAction
              action={deleteProposalAction}
              fields={{ id: p.id }}
              label="Excluir"
              tone="danger"
              confirmMessage={`Excluir a proposta de ${p.clientName}?`}
            />
          </div>
        )}
      </section>
      {state === "draft" ? (
        <ProposalForm
          id={p.id}
          clients={clients.map((c) => ({ id: c.id, name: c.name }))}
          clientId={p.clientId}
          clientName={p.clientName}
          validUntil={p.validUntil}
          content={p.content}
        />
      ) : null}
    </>
  );
}
