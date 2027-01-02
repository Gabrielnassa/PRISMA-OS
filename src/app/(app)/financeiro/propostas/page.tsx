import type { Metadata } from "next";
import Link from "next/link";
import { requireAuth } from "@/server/auth/next";
import { can } from "@/server/authz/permissions";
import { listProposals } from "@/server/services/proposals";
import { Dot, EmptyState, LinkButton, PageHeader, Table, Td, Th } from "@/components/ui";
import { dateInTimeZone } from "@/lib/ads/dates";
import { formatBrl } from "@/lib/finance";
import { monthlyTotal, onceTotal, PROPOSAL_LABELS, PROPOSAL_TONES, proposalState } from "@/lib/proposal";
import { AGENCY_TIME_ZONE } from "@/lib/schedule-time";

export const metadata: Metadata = { title: "Propostas" };

export default async function ProposalsPage() {
  const auth = await requireAuth();
  if (!can(auth.role, "finance.view"))
    return <EmptyState title="Acesso restrito" description="O financeiro fica visível para administradores." />;
  const proposals = await listProposals(auth);
  const today = dateInTimeZone(new Date(), AGENCY_TIME_ZONE);
  const create = can(auth.role, "finance.manage") ? (
    <LinkButton href="/financeiro/propostas/nova">Nova proposta</LinkButton>
  ) : undefined;
  return (
    <>
      <PageHeader
        eyebrow={
          <Link href="/financeiro" className="hover:text-fg">
            Financeiro
          </Link>
        }
        title="Propostas"
        description="Proposta e contrato no mesmo documento. O cliente aceita pelo link."
        actions={proposals.length ? create : undefined}
      />
      {proposals.length === 0 ? (
        <EmptyState title="Nenhuma proposta ainda" action={create} />
      ) : (
        <Table>
          <thead>
            <tr>
              <Th scope="col">Cliente</Th>
              <Th scope="col">Situação</Th>
              <Th scope="col">Vale até</Th>
              <Th scope="col" className="text-right">
                Por mês
              </Th>
              <Th scope="col" className="text-right">
                Uma vez
              </Th>
            </tr>
          </thead>
          <tbody>
            {proposals.map((p) => {
              const state = proposalState(p, today);
              const value = (v: number) => (v ? formatBrl(v) : "—");
              return (
                <tr key={p.id}>
                  <Td className="min-w-44">
                    <Link href={`/financeiro/propostas/${p.id}`} className="font-medium text-fg hover:underline">
                      {p.clientName}
                    </Link>
                  </Td>
                  <Td className="whitespace-nowrap">
                    <Dot tone={PROPOSAL_TONES[state]}>
                      {PROPOSAL_LABELS[state]}
                      {state === "sent" && p.openedAt ? ", já abriu" : ""}
                      {state === "accepted" && !p.contractedAt ? ", falta o contrato" : ""}
                    </Dot>
                  </Td>
                  <Td className="tabular whitespace-nowrap">{p.validUntil.split("-").reverse().join("/")}</Td>
                  <Td className="tabular text-right whitespace-nowrap">{value(monthlyTotal(p.content.items))}</Td>
                  <Td className="tabular text-right whitespace-nowrap">{value(onceTotal(p.content.items))}</Td>
                </tr>
              );
            })}
          </tbody>
        </Table>
      )}
    </>
  );
}
