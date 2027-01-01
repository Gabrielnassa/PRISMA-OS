import type { Metadata } from "next";
import { publicProposal } from "@/server/services/proposals";
import { dateInTimeZone } from "@/lib/ads/dates";
import { proposalState } from "@/lib/proposal";
import { AGENCY_TIME_ZONE } from "@/lib/schedule-time";
import { PrintButton } from "@/components/print-button";
import { ProposalView } from "@/components/proposal-view";
import { ProposalDecision } from "./decision-form";

export const metadata: Metadata = { title: "Proposta", robots: { index: false, follow: false } };

/** Proposta pelo link enviado ao cliente: ler, salvar em PDF, aceitar ou recusar. */
export default async function PublicProposalPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const p = await publicProposal(token);
  if (!p)
    return (
      <div data-theme="light" className="min-h-dvh">
        <div className="mx-auto max-w-md px-6 py-24 text-fg">
          <h1 className="text-lg font-semibold text-fg">Proposta indisponível</h1>
          <p className="mt-2 text-md text-muted">A agência trocou ou retirou este link. Peça um novo.</p>
        </div>
      </div>
    );
  const state = proposalState(p, dateInTimeZone(new Date(), AGENCY_TIME_ZONE));
  return (
    <div data-theme="light" className="min-h-dvh">
      <div className="mx-auto flex max-w-4xl justify-end px-6 pt-6 sm:px-10 print:hidden">
        <PrintButton />
      </div>
      <ProposalView
        organizationName={p.organizationName}
        clientName={p.clientName}
        validUntil={p.validUntil}
        content={p.content}
        accepted={
          state === "accepted" && p.decidedAt && p.contentHash
            ? { name: p.decidedName ?? "", document: null, at: p.decidedAt, hash: p.contentHash }
            : null
        }
      />
      <section aria-label="Resposta" className="mx-auto max-w-4xl px-6 pb-16 sm:px-10 print:hidden">
        <div className="border-t border-line pt-6">
          {state === "sent" ? (
            <ProposalDecision token={token} />
          ) : (
            <p role="status" className="text-md text-fg">
              {state === "accepted"
                ? "Proposta aceita. Salve uma cópia em PDF; a agência foi avisada."
                : state === "declined"
                  ? "Proposta recusada. A agência foi avisada."
                  : "A validade desta proposta passou. Peça uma nova à agência."}
            </p>
          )}
        </div>
      </section>
    </div>
  );
}
