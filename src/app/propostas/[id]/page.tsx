import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { requireAuth } from "@/server/auth/next";
import { can } from "@/server/authz/permissions";
import { NotFoundError } from "@/server/errors";
import { getProposal } from "@/server/services/proposals";
import { PrintButton } from "@/components/print-button";
import { ProposalView } from "@/components/proposal-view";

export const metadata: Metadata = { title: "Proposta" };

/** O documento como o cliente vê, para conferir, imprimir ou salvar em PDF. */
export default async function ProposalDocumentPage({ params }: { params: Promise<{ id: string }> }) {
  const auth = await requireAuth();
  if (!can(auth.role, "finance.view")) notFound();
  const { id } = await params;
  const p = await getProposal(auth, id).catch((err) => {
    if (err instanceof NotFoundError) notFound();
    throw err;
  });
  return (
    <div data-theme="light" className="min-h-dvh">
      <div className="sticky top-0 z-10 border-b border-line bg-bg/95 px-4 py-3 backdrop-blur print:hidden">
        <div className="mx-auto flex max-w-4xl flex-wrap items-center justify-between gap-2">
          <a href={`/financeiro/propostas/${p.id}`} className="text-base text-muted hover:text-fg">
            ← Voltar à proposta
          </a>
          <PrintButton />
        </div>
      </div>
      <ProposalView
        organizationName={auth.organizationName}
        clientName={p.clientName}
        validUntil={p.validUntil}
        content={p.content}
        accepted={
          p.status === "accepted" && p.decidedAt && p.contentHash
            ? { name: p.decidedName ?? "", document: p.decidedDocument, at: p.decidedAt, hash: p.contentHash }
            : null
        }
      />
    </div>
  );
}
