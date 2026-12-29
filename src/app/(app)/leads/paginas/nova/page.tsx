import Link from "next/link";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { requireAuth } from "@/server/auth/next";
import { can } from "@/server/authz/permissions";
import { listClients } from "@/server/services/clients";
import { PageHeader } from "@/components/ui";
import { NewPageForm } from "../page-form";

export const metadata: Metadata = { title: "Nova página de destino" };

export default async function NewLandingPage({ searchParams }: { searchParams: Promise<{ cliente?: string }> }) {
  const auth = await requireAuth();
  if (!can(auth.role, "leads.manage")) redirect("/leads/paginas");
  const { cliente } = await searchParams;
  const clients = await listClients(auth);
  return (
    <>
      <PageHeader
        eyebrow={
          <Link href="/leads/paginas" className="hover:text-fg">
            Páginas de destino
          </Link>
        }
        title="Nova página"
        description="A página continua no site do cliente. Aqui você ganha o endereço que recebe os leads dela."
      />
      <NewPageForm
        clients={clients.map((c) => ({ id: c.id, name: c.name }))}
        clientId={clients.some((c) => c.id === cliente) ? cliente! : ""}
      />
    </>
  );
}
