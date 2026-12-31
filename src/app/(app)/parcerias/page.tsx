import Link from "next/link";
import type { Metadata } from "next";
import { requireAuth } from "@/server/auth/next";
import { can } from "@/server/authz/permissions";
import { listClients } from "@/server/services/clients";
import { listPartners, type PartnerListItem } from "@/server/services/partners";
import { FilterForm } from "@/components/filter-form";
import { Alert, Dot, EmptyState, Input, LinkButton, PageHeader, Select, Table, Td, Th, cx } from "@/components/ui";
import { shortDate } from "@/lib/ads/dates";
import { pageParam } from "@/lib/page-param";
import {
  AUTHORIZATION_LABELS,
  AUTHORIZATION_TONES,
  KIND_LABELS,
  PARTNER_KINDS,
  PARTNER_STAGE_LABELS,
  PARTNER_STAGE_TONES,
  PARTNER_STAGES,
} from "@/lib/partners";
import { plural } from "@/lib/text";

export const metadata: Metadata = { title: "Parcerias" };

type Search = { cliente?: string; tipo?: string; etapa?: string; q?: string; pagina?: string; excluida?: string };

function Row({ p, showClient }: { p: PartnerListItem; showClient: boolean }) {
  return (
    <tr className="hover:bg-surface">
      <Td className="min-w-48">
        <Link href={`/parcerias/${p.id}`} className="font-medium text-fg hover:underline">
          {p.name}
        </Link>
        <span className="block text-sm break-all text-muted">
          {KIND_LABELS[p.kind]}
          {p.handle ? ` · ${p.handle}` : ""}
        </span>
      </Td>
      {showClient ? <Td className="whitespace-nowrap">{p.clientName}</Td> : null}
      <Td className="whitespace-nowrap">
        <Dot tone={PARTNER_STAGE_TONES[p.stage]}>{PARTNER_STAGE_LABELS[p.stage]}</Dot>
      </Td>
      <Td className="min-w-44">
        {p.nextStep || (p.nextStepOn ? "Sem descrição" : "—")}
        {p.nextStepOn ? (
          <span className={cx("block text-sm", p.overdue ? "text-danger" : "text-muted")}>
            {p.overdue ? "Atrasado, era " : ""}
            {shortDate(p.nextStepOn)}
          </span>
        ) : null}
      </Td>
      <Td className="whitespace-nowrap">
        {p.authorization ? (
          <Dot tone={AUTHORIZATION_TONES[p.authorization.state]}>{AUTHORIZATION_LABELS[p.authorization.state]}</Dot>
        ) : (
          <span className="text-muted">Nenhuma</span>
        )}
      </Td>
      <Td className="tabular text-right font-mono">{p.audience === null ? "—" : p.audience.toLocaleString("pt-BR")}</Td>
      <Td className="tabular text-right font-mono">{p.deliveries}</Td>
    </tr>
  );
}

export default async function PartnersPage({ searchParams }: { searchParams: Promise<Search> }) {
  const auth = await requireAuth();
  const sp = await searchParams;
  const clients = await listClients(auth, { includeArchived: true });
  const clientId = clients.some((c) => c.id === sp.cliente) ? sp.cliente : undefined;
  const kind = PARTNER_KINDS.find((k) => k === sp.tipo);
  const stage = PARTNER_STAGES.find((s) => s === sp.etapa);
  const search = sp.q?.slice(0, 100) ?? "";
  const page = pageParam(sp.pagina);
  const { items, total, pageSize } = await listPartners(auth, { clientId, kind, stage, search, page });
  const manage = can(auth.role, "partners.manage");
  const filtered = Boolean(clientId || kind || stage || search);
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const href = (n: number) => {
    const u = new URLSearchParams(
      Object.entries({ cliente: clientId, tipo: kind, etapa: stage, q: search, pagina: n > 1 ? String(n) : "" }).filter(
        (e): e is [string, string] => Boolean(e[1]),
      ),
    ).toString();
    return u ? `/parcerias?${u}` : "/parcerias";
  };
  return (
    <>
      <PageHeader
        title="Parcerias"
        actions={
          manage ? (
            <LinkButton href={`/parcerias/nova${clientId ? `?cliente=${clientId}` : ""}`}>Nova parceria</LinkButton>
          ) : null
        }
      />
      {sp.excluida === "1" ? (
        <div className="mb-4">
          <Alert tone="success" title="Parceria excluída" />
        </div>
      ) : null}
      <FilterForm className="mb-4 grid grid-cols-2 gap-2 lg:grid-cols-4" action="/parcerias" role="search">
        <Input
          name="q"
          defaultValue={search}
          aria-label="Buscar"
          placeholder="Nome, perfil ou assunto"
          maxLength={100}
        />
        <Select name="cliente" defaultValue={clientId ?? ""} aria-label="Cliente">
          <option value="">Todos os clientes</option>
          {clients.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </Select>
        <Select name="tipo" defaultValue={kind ?? ""} aria-label="Tipo">
          <option value="">Todos os tipos</option>
          {PARTNER_KINDS.map((k) => (
            <option key={k} value={k}>
              {KIND_LABELS[k]}
            </option>
          ))}
        </Select>
        <Select name="etapa" defaultValue={stage ?? ""} aria-label="Etapa">
          <option value="">Todas as etapas</option>
          {PARTNER_STAGES.map((s) => (
            <option key={s} value={s}>
              {PARTNER_STAGE_LABELS[s]}
            </option>
          ))}
        </Select>
      </FilterForm>
      {items.length === 0 ? (
        <EmptyState
          title={filtered ? "Nenhuma parceria com estes filtros." : "Nenhuma parceria cadastrada."}
          description={
            filtered
              ? undefined
              : "Registre criadores UGC, influenciadores e jornalistas, com a autorização de uso de cada conteúdo."
          }
          action={
            filtered ? (
              <Link href="/parcerias" className="text-accent hover:underline">
                Limpar filtros
              </Link>
            ) : undefined
          }
        />
      ) : (
        <>
          <Table>
            <thead>
              <tr>
                <Th scope="col">Parceria</Th>
                {clientId ? null : <Th scope="col">Cliente</Th>}
                <Th scope="col">Etapa</Th>
                <Th scope="col">Próximo passo</Th>
                <Th scope="col">Autorização de uso</Th>
                <Th scope="col" className="text-right">
                  Público
                </Th>
                <Th scope="col" className="text-right">
                  Entregas
                </Th>
              </tr>
            </thead>
            <tbody>
              {items.map((p) => (
                <Row key={p.id} p={p} showClient={!clientId} />
              ))}
            </tbody>
          </Table>
          <div className="mt-3 flex flex-wrap items-center gap-4 text-sm text-muted">
            <span>{plural(total, "parceria", "parcerias")}</span>
            {pages > 1 ? (
              <nav aria-label="Páginas" className="flex items-center gap-3">
                {page > 1 ? (
                  <Link href={href(page - 1)} className="text-accent hover:underline">
                    Anterior
                  </Link>
                ) : null}
                <span>
                  Página {page} de {pages}
                </span>
                {page < pages ? (
                  <Link href={href(page + 1)} className="text-accent hover:underline">
                    Próxima
                  </Link>
                ) : null}
              </nav>
            ) : null}
          </div>
        </>
      )}
    </>
  );
}
