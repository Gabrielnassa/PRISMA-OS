import type { Metadata } from "next";
import { requireAuth } from "@/server/auth/next";
import { listClients } from "@/server/services/clients";
import { listMedia } from "@/server/services/media";
import { getDiagnosisBriefing } from "@/server/services/ads-diagnoses";
import { getCustomSkillRunText } from "@/server/services/custom-skills";
import { providerStatus } from "@/server/ai/gateway";
import { TEMPLATES } from "@/server/render/templates";
import { can } from "@/server/authz/permissions";
import { FAMILY_LABELS } from "@/lib/brand";
import { queryBriefing } from "@/lib/seo/opportunities";
import { EmptyState, LinkButton, PageHeader } from "@/components/ui";
import { CreateForm } from "./create-form";

export const metadata: Metadata = { title: "Criar" };

export default async function CreatePage({
  searchParams,
}: {
  searchParams: Promise<{ cliente?: string; de?: string; campanha?: string; ideia?: string; busca?: string }>;
}) {
  const auth = await requireAuth();
  const { cliente: clienteParam, de, campanha, ideia, busca } = await searchParams;
  if (!can(auth.role, "content.create")) {
    return (
      <EmptyState title="Sem permissão para criar" description="Seu acesso permite revisar e consultar as peças." />
    );
  }
  const clients = (await listClients(auth)).filter((c) => c.status !== "archived");
  if (clients.length === 0) {
    return (
      <>
        <PageHeader title="Criar conteúdo" />
        <EmptyState
          title={can(auth.role, "client.create") ? "Cadastre um cliente primeiro" : "Nenhum cliente liberado para você"}
          description={can(auth.role, "client.create") ? undefined : "Peça à administração para liberar."}
          action={
            can(auth.role, "client.create") ? <LinkButton href="/clientes">Ir para Clientes</LinkButton> : undefined
          }
        />
      </>
    );
  }
  // ?de=<execução>: o resultado de uma skill personalizada vira o briefing (no cliente dela).
  const fromSkill = de ? await getCustomSkillRunText(auth, de) : null;
  // ?campanha=<diagnóstico>&ideia=<n>: a ideia de criativo do diagnóstico vira o briefing.
  const fromCampaign = campanha
    ? await getDiagnosisBriefing(auth, campanha, /^\d$/.test(ideia ?? "") ? Number(ideia) : null)
    : null;
  const source = fromCampaign ?? fromSkill;
  // ?busca=<termo>: uma busca do Google (tela SEO) vira o pedido.
  const query = busca?.trim().slice(0, 200);
  const cliente = source?.clientId ?? clienteParam;
  const clientId = clients.some((c) => c.id === cliente) ? cliente! : clients.length === 1 ? clients[0]!.id : null;
  const images = clientId ? await listMedia(auth, { clientId, imagesOnly: true, limit: 60 }) : { items: [] };
  const provider = await providerStatus(auth.organizationId);
  return (
    <>
      <PageHeader title="Criar conteúdo" />
      <CreateForm
        clients={clients.map((c) => ({ id: c.id, name: c.name }))}
        clientId={clientId}
        templates={TEMPLATES.map((t) => ({
          id: t.id,
          name: t.name,
          familyLabel: FAMILY_LABELS[t.family],
          formats: t.formats,
          aspects: t.aspects,
          image: t.image,
        }))}
        images={images.items
          .filter((i) => i.kind !== "logo")
          .map((i) => ({ id: i.id, filename: i.filename, altText: i.altText }))}
        providerReady={provider.configured}
        providerDemo={provider.isDemo}
        initialBriefing={
          source
            ? source.clientId === clientId
              ? source.text.slice(0, 6000)
              : undefined
            : query
              ? queryBriefing(query)
              : undefined
        }
        initialTitle={fromCampaign && fromCampaign.clientId === clientId ? fromCampaign.title : undefined}
      />
    </>
  );
}
