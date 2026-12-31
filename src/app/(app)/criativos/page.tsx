import type { Metadata } from "next";
import Link from "next/link";
import { z } from "zod";
import { FilterForm } from "@/components/filter-form";
import { Badge, Button, Dot, EmptyState, LinkButton, PageHeader, Select, formatRelative } from "@/components/ui";
import { CREATIVE_STATUSES, CREATIVE_STATUS_LABELS, type CreativeStatus } from "@/lib/creatives";
import { pageParam } from "@/lib/page-param";
import { plural } from "@/lib/text";
import { requireAuth } from "@/server/auth/next";
import { can } from "@/server/authz/permissions";
import { listClients } from "@/server/services/clients";
import { CREATIVES_PAGE, listCreatives } from "@/server/services/creatives";

export const metadata: Metadata = { title: "Criativos" };

const CREATIVE_TONES = { draft: "neutral", approved: "success", discarded: "neutral" } as const;

export default async function CreativesPage({
  searchParams,
}: {
  searchParams: Promise<{ cliente?: string; campanha?: string; situacao?: string; pagina?: string }>;
}) {
  const auth = await requireAuth();
  const sp = await searchParams;
  const clients = await listClients(auth);
  const clientId = clients.some((c) => c.id === sp.cliente) ? sp.cliente : undefined;
  const status = CREATIVE_STATUSES.find((s) => s === sp.situacao) as CreativeStatus | undefined;
  // Vindo da página da campanha; um endereço inválido é ignorado.
  const campaignId = z.string().uuid().safeParse(sp.campanha).data;
  const page = pageParam(sp.pagina);
  const { items, total } = await listCreatives(auth, { clientId, campaignId, status, page });
  const canCreate = can(auth.role, "content.create");
  const filtered = Boolean(clientId || campaignId || status);
  const create = (
    <LinkButton href={`/criativos/novo${clientId ? `?cliente=${clientId}` : ""}`}>Novos criativos</LinkButton>
  );
  const pageHref = (p: number) =>
    `/criativos?${new URLSearchParams({ ...(clientId ? { cliente: clientId } : {}), ...(campaignId ? { campanha: campaignId } : {}), ...(status ? { situacao: status } : {}), pagina: String(p) })}`;
  return (
    <>
      <PageHeader title="Criativos" actions={canCreate ? create : null} />
      {total || filtered ? (
        <FilterForm className="mb-6 grid gap-2 sm:grid-cols-[220px_180px_auto] sm:justify-start" action="/criativos">
          <Select name="cliente" defaultValue={clientId ?? ""} aria-label="Cliente">
            <option value="">Todos os clientes</option>
            {clients.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </Select>
          <Select name="situacao" defaultValue={status ?? ""} aria-label="Situação">
            <option value="">Em uso</option>
            {CREATIVE_STATUSES.map((s) => (
              <option key={s} value={s}>
                {CREATIVE_STATUS_LABELS[s]}
              </option>
            ))}
          </Select>
          {campaignId ? <input type="hidden" name="campanha" value={campaignId} /> : null}
          <Button type="submit" variant="secondary">
            Filtrar
          </Button>
        </FilterForm>
      ) : null}
      {campaignId ? (
        <p className="mb-4 text-base text-muted">
          Só os de {items[0]?.campaignName ?? "uma campanha"}.{" "}
          <Link href="/criativos" className="text-accent hover:underline">
            Ver todos
          </Link>
        </p>
      ) : null}
      {items.length === 0 ? (
        <EmptyState
          title={filtered ? "Nenhum criativo com este filtro" : "Nenhum criativo ainda"}
          description={
            filtered
              ? undefined
              : "A IA escreve variações de anúncio a partir de uma campanha ou do seu pedido e cria a imagem e o vídeo de cada uma."
          }
          action={!filtered && canCreate ? create : undefined}
        />
      ) : (
        <ul className="grid grid-cols-2 gap-x-4 gap-y-6 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6">
          {items.map((k) => (
            <li key={k.id} className="min-w-0">
              <Link href={`/criativos/${k.id}`} className="group block">
                <span className="block aspect-[4/5] overflow-hidden rounded-md border border-line bg-surface">
                  {k.coverId ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={`/api/media/${k.coverId}`} alt="" loading="lazy" className="h-full w-full object-cover" />
                  ) : (
                    <span className="flex h-full items-center justify-center px-3 text-center text-sm text-muted">
                      Sem imagem
                    </span>
                  )}
                </span>
                <span className="mt-2 block truncate text-base font-medium text-fg group-hover:underline">
                  {k.angle}
                </span>
              </Link>
              <p className="truncate text-sm text-muted">{k.clientName}</p>
              <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted">
                <Dot tone={CREATIVE_TONES[k.status]}>{CREATIVE_STATUS_LABELS[k.status]}</Dot>
                <span>{formatRelative(k.createdAt)}</span>
                {k.isDemo ? <Badge tone="warning">Demonstração</Badge> : null}
              </p>
            </li>
          ))}
        </ul>
      )}
      {total ? (
        <div className="mt-6 flex justify-between text-base text-muted">
          <span>{plural(total, "criativo", "criativos")}</span>
          <span className="flex gap-3">
            {page > 1 ? <Link href={pageHref(page - 1)}>← Anterior</Link> : null}
            {page * CREATIVES_PAGE < total ? <Link href={pageHref(page + 1)}>Próxima →</Link> : null}
          </span>
        </div>
      ) : null}
    </>
  );
}
