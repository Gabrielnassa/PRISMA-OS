import Link from "next/link";
import type { Metadata } from "next";
import { requireAuth } from "@/server/auth/next";
import { can } from "@/server/authz/permissions";
import { listClients } from "@/server/services/clients";
import { EmptyState, PageHeader } from "@/components/ui";
import { NewPartnerForm } from "../forms";

export const metadata: Metadata = { title: "Nova parceria" };

export default async function NewPartnerPage({ searchParams }: { searchParams: Promise<{ cliente?: string }> }) {
  const auth = await requireAuth();
  const { cliente } = await searchParams;
  if (!can(auth.role, "partners.manage"))
    return <EmptyState title="Sem permissão para cadastrar" description="Seu acesso permite consultar as parcerias." />;
  const clients = (await listClients(auth)).filter((c) => c.status !== "archived");
  const chosen = clients.find((c) => c.id === cliente) ?? (clients.length === 1 ? clients[0] : undefined);
  return (
    <>
      <PageHeader
        eyebrow={
          <Link href="/parcerias" className="hover:text-fg">
            Parcerias
          </Link>
        }
        title="Nova parceria"
      />
      {clients.length ? (
        <NewPartnerForm clients={clients.map((c) => ({ id: c.id, name: c.name }))} clientId={chosen?.id ?? ""} />
      ) : (
        <EmptyState title="Cadastre um cliente primeiro." />
      )}
    </>
  );
}
