import type { Metadata } from "next";
import Link from "next/link";
import { requireAuth } from "@/server/auth/next";
import { can } from "@/server/authz/permissions";
import { listContracts } from "@/server/services/finance";
import { EmptyState, PageHeader } from "@/components/ui";
import { dateInTimeZone } from "@/lib/ads/dates";
import { formatBrl } from "@/lib/finance";
import { AGENCY_TIME_ZONE } from "@/lib/schedule-time";
import { ContractForm } from "../forms";

export const metadata: Metadata = { title: "Contratos" };

const br = (d: string) => d.split("-").reverse().join("/");

export default async function ContractsPage({ searchParams }: { searchParams: Promise<{ cliente?: string }> }) {
  const auth = await requireAuth();
  if (!can(auth.role, "finance.view"))
    return <EmptyState title="Acesso restrito" description="O financeiro fica visível para administradores." />;
  const [{ cliente }, contracts] = await Promise.all([searchParams, listContracts(auth)]);
  const today = dateInTimeZone(new Date(), AGENCY_TIME_ZONE);
  return (
    <>
      <PageHeader
        eyebrow={
          <Link href="/financeiro" className="hover:text-fg">
            Financeiro
          </Link>
        }
        title="Contratos"
        description="A mensalidade de cada cliente. As cobranças são criadas a partir deste mês."
      />
      {contracts.length === 0 ? (
        <EmptyState title="Nenhum cliente cadastrado." />
      ) : (
        <ul className="divide-y divide-line border-y border-line">
          {contracts.map((c) => (
            <li key={c.clientId}>
              <details open={c.clientId === cliente} className="group">
                <summary className="flex cursor-pointer flex-wrap items-baseline justify-between gap-x-6 gap-y-1 py-3 text-base">
                  <span className="font-medium text-fg group-hover:underline">{c.clientName}</span>
                  <span className="flex items-baseline gap-4">
                    <span className={c.monthlyFee === null ? "text-muted" : "tabular text-fg"}>
                      {c.monthlyFee === null
                        ? "Sem contrato"
                        : `${formatBrl(c.monthlyFee)}, todo dia ${c.dueDay}${c.endsOn ? `, até ${br(c.endsOn)}` : ""}`}
                    </span>
                    <span className="w-20 text-right text-sm text-accent">
                      {c.monthlyFee === null ? "Cadastrar" : "Editar"}
                    </span>
                  </span>
                </summary>
                <div className="pb-5">
                  <ContractForm contract={c} today={today} />
                </div>
              </details>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
