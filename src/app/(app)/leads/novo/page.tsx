import Link from "next/link";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { requireAuth } from "@/server/auth/next";
import { can } from "@/server/authz/permissions";
import { listClients } from "@/server/services/clients";
import { EmptyState, LinkButton, PageHeader } from "@/components/ui";
import { NewLeadForm } from "../lead-form";

export const metadata: Metadata = { title: "Novo lead" };

export default async function NewLeadPage({ searchParams }: { searchParams: Promise<{ cliente?: string }> }) {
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
        title="Novo lead"
      />
      {clients.length ? (
        <NewLeadForm
          clients={clients.map((c) => ({ id: c.id, name: c.name }))}
          clientId={clients.some((c) => c.id === cliente) ? cliente! : clients.length === 1 ? clients[0]!.id : ""}
          me={{ id: auth.userId, name: `Eu (${auth.userName})` }}
        />
      ) : (
        <EmptyState
          title="Nenhum cliente ativo"
          description="Todo lead pertence a um cliente."
          action={<LinkButton href="/clientes">Ver clientes</LinkButton>}
        />
      )}
    </>
  );
}
