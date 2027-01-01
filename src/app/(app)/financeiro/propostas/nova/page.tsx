import type { Metadata } from "next";
import Link from "next/link";
import { requireAuth } from "@/server/auth/next";
import { can } from "@/server/authz/permissions";
import { listClients } from "@/server/services/clients";
import { blankProposal } from "@/server/services/proposals";
import { EmptyState, PageHeader } from "@/components/ui";
import { ProposalForm } from "../form";

export const metadata: Metadata = { title: "Nova proposta" };

export default async function NewProposalPage() {
  const auth = await requireAuth();
  if (!can(auth.role, "finance.manage"))
    return <EmptyState title="Acesso restrito" description="O financeiro fica visível para administradores." />;
  const [clients, blank] = await Promise.all([listClients(auth), blankProposal(auth)]);
  return (
    <>
      <PageHeader
        eyebrow={
          <Link href="/financeiro/propostas" className="hover:text-fg">
            Propostas
          </Link>
        }
        title="Nova proposta"
      />
      <ProposalForm
        id={null}
        clients={clients.map((c) => ({ id: c.id, name: c.name }))}
        clientId={null}
        clientName=""
        validUntil={blank.validUntil}
        content={blank.content}
      />
    </>
  );
}
