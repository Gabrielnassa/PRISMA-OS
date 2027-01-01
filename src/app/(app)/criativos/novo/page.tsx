import type { Metadata } from "next";
import Link from "next/link";
import { EmptyState, LinkButton, PageHeader, TabLinks } from "@/components/ui";
import { VERDICT_LABELS } from "@/lib/ads/verdict";
import { providerStatus } from "@/server/ai/gateway";
import { requireAuth } from "@/server/auth/next";
import { can } from "@/server/authz/permissions";
import { listCampaigns } from "@/server/services/ads-campaigns";
import { listClients } from "@/server/services/clients";
import { NewCreativesForm, WriteCreativeForm } from "./new-form";

export const metadata: Metadata = { title: "Novos criativos" };

export default async function NewCreativesPage({
  searchParams,
}: {
  searchParams: Promise<{ cliente?: string; campanha?: string; modo?: string }>;
}) {
  const auth = await requireAuth();
  const sp = await searchParams;
  const header = (
    <PageHeader
      eyebrow={
        <Link href="/criativos" className="hover:text-fg">
          Criativos
        </Link>
      }
      title="Novos criativos"
    />
  );
  if (!can(auth.role, "content.create"))
    return (
      <>
        {header}
        <EmptyState title="Sem permissão para criar" description="Seu acesso permite ver os criativos." />
      </>
    );
  const clients = (await listClients(auth)).filter((c) => c.status !== "archived");
  if (!clients.length)
    return (
      <>
        {header}
        <EmptyState
          title="Cadastre um cliente primeiro"
          action={
            can(auth.role, "client.create") ? <LinkButton href="/clientes">Ir para Clientes</LinkButton> : undefined
          }
        />
      </>
    );
  const campaigns = await listCampaigns(auth);
  const from = campaigns.find((c) => c.id === sp.campanha);
  const wanted = from?.clientId ?? sp.cliente;
  const provider = await providerStatus(auth.organizationId, "creative.ads");
  const manual = sp.modo === "escrever";
  const href = (modo: string) =>
    `/criativos/novo?${new URLSearchParams({ ...(wanted ? { cliente: wanted } : {}), ...(from ? { campanha: from.id } : {}), modo })}`;
  const Form = manual ? WriteCreativeForm : NewCreativesForm;
  return (
    <>
      {header}
      <TabLinks
        active={manual ? "escrever" : "ia"}
        tabs={[
          { id: "ia", label: "Com IA", href: href("ia") },
          { id: "escrever", label: "Escrever à mão", href: href("escrever") },
        ]}
      />
      <Form
        clients={clients.map((c) => ({ id: c.id, name: c.name }))}
        campaigns={campaigns.map((c) => ({
          id: c.id,
          clientId: c.clientId,
          name: `${c.name} (${VERDICT_LABELS[c.verdict].toLowerCase()})`,
        }))}
        clientId={clients.some((c) => c.id === wanted) ? wanted! : clients.length === 1 ? clients[0]!.id : ""}
        campaignId={from?.id ?? ""}
        ready={provider.configured}
      />
    </>
  );
}
