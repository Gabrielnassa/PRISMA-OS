import Link from "next/link";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { requireAuth } from "@/server/auth/next";
import { can } from "@/server/authz/permissions";
import { listClients } from "@/server/services/clients";
import { PageHeader } from "@/components/ui";
import { LEAD_COLUMNS, MAX_IMPORT_ROWS } from "@/lib/leads/csv";
import { ImportForm } from "./import-form";

export const metadata: Metadata = { title: "Importar leads" };

export default async function ImportLeadsPage({ searchParams }: { searchParams: Promise<{ cliente?: string }> }) {
  const auth = await requireAuth();
  if (!can(auth.role, "leads.manage")) redirect("/leads");
  const { cliente } = await searchParams;
  const clients = await listClients(auth);
  return (
    <>
      <PageHeader
        eyebrow={
          <Link href="/leads" className="hover:text-fg">
            Leads
          </Link>
        }
        title="Importar CSV"
        description={`Até ${MAX_IMPORT_ROWS.toLocaleString("pt-BR")} linhas, separadas por ponto e vírgula ou vírgula. A primeira linha traz os nomes das colunas. Cada lead precisa de e-mail ou telefone; o resto é opcional.`}
      />
      <ImportForm
        clients={clients.map((c) => ({ id: c.id, name: c.name }))}
        clientId={clients.some((c) => c.id === cliente) ? cliente! : ""}
        columns={Object.values(LEAD_COLUMNS)}
      />
    </>
  );
}
