import Link from "next/link";
import type { Metadata } from "next";
import { requireAuth } from "@/server/auth/next";
import { can } from "@/server/authz/permissions";
import { listClients } from "@/server/services/clients";
import { funnelSummary, listLeads, type FunnelSummary } from "@/server/services/leads";
import { listLandingPages } from "@/server/services/landing-pages";
import { assignableMembers } from "@/server/services/tasks";
import { Termo } from "@/components/termo";
import {
  Alert,
  Button,
  Dot,
  EmptyState,
  Input,
  LinkButton,
  PageHeader,
  Select,
  Stat,
  StatGroup,
  Table,
  Td,
  Th,
  cx,
  formatDateTime,
  formatRelative,
} from "@/components/ui";
import { FilterForm } from "@/components/filter-form";
import { formatMetric } from "@/lib/metrics";
import { pageParam } from "@/lib/page-param";
import { plural } from "@/lib/text";
import { isLeadSource, LEAD_SOURCES, SOURCE_LABELS } from "@/lib/leads/sources";
import { isLeadStage, LEAD_STAGES, STAGE_LABELS } from "@/lib/leads/stages";
import { daysSince, formatDays, formatMoney, STAGE_TONES, STALE_DAYS } from "./format";
import { StageSelect } from "./stage-select";
import { LeadTabs } from "./tabs";

export const metadata: Metadata = { title: "Leads" };

const PERIODS = [
  [7, "Últimos 7 dias"],
  [30, "Últimos 30 dias"],
  [90, "Últimos 90 dias"],
  [365, "Últimos 12 meses"],
] as const;

type Search = {
  cliente?: string;
  etapa?: string;
  origem?: string;
  responsavel?: string;
  pagina_destino?: string;
  periodo?: string;
  q?: string;
  pagina?: string;
  excluido?: string;
  importados?: string;
};

function Funnel({ f }: { f: FunnelSummary }) {
  const rate = (label: string, r: FunnelSummary["toMql"], days: number | null) => (
    <Stat
      label={label}
      value={<span title={r.reason ?? undefined}>{formatMetric("conv_total", r.value)}</span>}
      hint={days === null ? undefined : `em ${formatDays(days)}`}
    />
  );
  return (
    <StatGroup>
      <Stat label="Leads" value={f.leads.toLocaleString("pt-BR")} />
      {rate("Lead → MQL", f.toMql, f.daysToMql)}
      {rate("MQL → SQL", f.toSql, f.daysToSql)}
      {rate("SQL → cliente", f.toCustomer, f.daysToCustomer)}
      <Stat label="Clientes" value={f.customers.toLocaleString("pt-BR")} />
      <Stat label="Perdidos" value={f.lost.toLocaleString("pt-BR")} />
    </StatGroup>
  );
}

export default async function LeadsPage({ searchParams }: { searchParams: Promise<Search> }) {
  const auth = await requireAuth();
  const sp = await searchParams;
  const clients = await listClients(auth, { includeArchived: true });
  const clientId = clients.some((c) => c.id === sp.cliente) ? sp.cliente : undefined;
  const [members, pages] = await Promise.all([
    clientId ? assignableMembers(auth, clientId) : [{ id: auth.userId, name: "Comigo" }],
    listLandingPages(auth, clientId),
  ]);
  const days = PERIODS.find(([d]) => String(d) === sp.periodo)?.[0];
  const filters = {
    clientId,
    source: isLeadSource(sp.origem) ? sp.origem : undefined,
    ownerId: sp.responsavel === "none" || members.some((m) => m.id === sp.responsavel) ? sp.responsavel : undefined,
    landingPageId: pages.some((p) => p.id === sp.pagina_destino) ? sp.pagina_destino : undefined,
    days,
  };
  const stage = isLeadStage(sp.etapa) ? sp.etapa : undefined;
  const search = sp.q?.slice(0, 100) ?? "";
  const page = pageParam(sp.pagina);
  const [{ items, total, pageSize }, funnel] = await Promise.all([
    listLeads(auth, { ...filters, stage, search, page }),
    funnelSummary(auth, filters),
  ]);
  const manage = can(auth.role, "leads.manage");
  const filtered = Boolean(stage || search || Object.values(filters).some(Boolean));
  const pagesTotal = Math.max(1, Math.ceil(total / pageSize));
  const imported = /^\d{1,5}$/.test(sp.importados ?? "") ? Number(sp.importados) : 0;
  const qs = (p: number) => {
    const u = new URLSearchParams();
    for (const [k, v] of Object.entries({
      cliente: clientId,
      etapa: stage,
      origem: filters.source,
      responsavel: filters.ownerId,
      pagina_destino: filters.landingPageId,
      periodo: days ? String(days) : undefined,
      q: search,
      pagina: String(p),
    }))
      if (v) u.set(k, v);
    return `/leads?${u.toString()}`;
  };

  return (
    <>
      <PageHeader
        title="Leads"
        actions={
          manage ? (
            <>
              {clientId ? (
                <a
                  href={`/api/leads/exportar?cliente=${clientId}`}
                  className="px-1 text-base text-muted hover:text-fg hover:underline"
                >
                  Exportar CSV
                </a>
              ) : null}
              <LinkButton href={`/leads/importar${clientId ? `?cliente=${clientId}` : ""}`} variant="secondary">
                Importar CSV
              </LinkButton>
              <LinkButton href={`/leads/novo${clientId ? `?cliente=${clientId}` : ""}`}>Novo lead</LinkButton>
            </>
          ) : null
        }
      />
      <LeadTabs active="leads" />
      {sp.excluido === "1" ? (
        <div className="mb-4">
          <Alert tone="success" title="Lead excluído">
            Os dados e o histórico dele foram apagados.
          </Alert>
        </div>
      ) : null}
      {imported ? (
        <div className="mb-4">
          <Alert tone="success" title={plural(imported, "lead importado", "leads importados")} />
        </div>
      ) : null}
      <FilterForm className="mb-4 grid gap-2 sm:grid-cols-2 lg:grid-cols-4" action="/leads" role="search">
        <Input
          name="q"
          defaultValue={search}
          aria-label="Buscar"
          placeholder={can(auth.role, "leads.contact") ? "Nome, e-mail ou telefone" : "Nome"}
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
        <Select name="etapa" defaultValue={stage ?? ""} aria-label="Etapa">
          <option value="">Todas as etapas</option>
          {LEAD_STAGES.map((s) => (
            <option key={s} value={s}>
              {STAGE_LABELS[s]}
            </option>
          ))}
        </Select>
        <Select name="origem" defaultValue={filters.source ?? ""} aria-label="Origem">
          <option value="">Todas as origens</option>
          {LEAD_SOURCES.map((s) => (
            <option key={s} value={s}>
              {SOURCE_LABELS[s]}
            </option>
          ))}
        </Select>
        <Select name="responsavel" defaultValue={filters.ownerId ?? ""} aria-label="Responsável">
          <option value="">Qualquer responsável</option>
          <option value="none">Sem responsável</option>
          {members.map((m) => (
            <option key={m.id} value={m.id}>
              {m.name}
            </option>
          ))}
        </Select>
        <Select name="pagina_destino" defaultValue={filters.landingPageId ?? ""} aria-label="Página de destino">
          <option value="">Qualquer página</option>
          {pages.map((p) => (
            <option key={p.id} value={p.id}>
              {clientId ? p.name : `${p.clientName} · ${p.name}`}
            </option>
          ))}
        </Select>
        <Select name="periodo" defaultValue={days ? String(days) : ""} aria-label="Recebidos em">
          <option value="">Qualquer data</option>
          {PERIODS.map(([d, label]) => (
            <option key={d} value={d}>
              {label}
            </option>
          ))}
        </Select>
        <div className="flex items-center gap-3">
          <Button type="submit" variant="secondary">
            Buscar
          </Button>
          {filtered ? (
            <Link href="/leads" className="text-base text-muted hover:text-fg hover:underline">
              Limpar
            </Link>
          ) : null}
        </div>
      </FilterForm>
      {funnel.leads > 0 ? (
        <div className="mb-4">
          <Funnel f={funnel} />
        </div>
      ) : null}
      {items.length === 0 ? (
        filtered ? (
          <EmptyState title="Nenhum lead com estes filtros" />
        ) : (
          <EmptyState
            title="Nenhum lead ainda"
            description="Cadastre à mão, importe um CSV ou ligue o formulário de uma página de destino."
            action={
              manage ? (
                <LinkButton href="/leads/paginas/nova" variant="secondary" size="sm">
                  Ligar uma página
                </LinkButton>
              ) : undefined
            }
          />
        )
      ) : (
        <>
          <Table>
            <thead>
              <tr>
                <Th>Nome</Th>
                <Th className="max-sm:hidden">Contato</Th>
                {clientId ? null : <Th>Cliente</Th>}
                <Th>Etapa</Th>
                <Th>Origem</Th>
                <Th>Responsável</Th>
                <Th className="text-right">Na etapa</Th>
                <Th className="text-right">Valor</Th>
                <Th className="text-right">Recebido</Th>
              </tr>
            </thead>
            <tbody>
              {items.map((l) => {
                const age = daysSince(l.stageChangedAt);
                const stale = age >= STALE_DAYS && (l.stage === "mql" || l.stage === "sql" || l.stage === "lead");
                return (
                  <tr key={l.id} className="hover:bg-surface">
                    <Td>
                      <Link
                        href={`/leads/${l.id}`}
                        className="block max-w-56 truncate font-medium text-fg hover:underline"
                        title={l.name}
                      >
                        {l.name}
                      </Link>
                    </Td>
                    <Td className="text-muted max-sm:hidden">
                      <span className="block max-w-56 truncate" title={l.email ?? l.phone ?? undefined}>
                        {l.email ?? l.phone ?? "—"}
                      </span>
                    </Td>
                    {clientId ? null : (
                      <Td>
                        <span className="block max-w-44 truncate" title={l.clientName}>
                          {l.clientName}
                        </span>
                      </Td>
                    )}
                    <Td>
                      {manage && !l.anonymized ? (
                        <StageSelect leadId={l.id} name={l.name} stage={l.stage} />
                      ) : (
                        <Dot tone={STAGE_TONES[l.stage]}>{STAGE_LABELS[l.stage]}</Dot>
                      )}
                    </Td>
                    <Td className="whitespace-nowrap text-muted">{SOURCE_LABELS[l.source]}</Td>
                    <Td className="whitespace-nowrap">{l.ownerName ?? <span className="text-muted">Ninguém</span>}</Td>
                    <Td
                      className={cx(
                        "tabular text-right font-mono whitespace-nowrap",
                        stale ? "text-warn" : "text-muted",
                      )}
                    >
                      <span title={stale ? `Parado há ${age} dias nesta etapa` : undefined}>{formatDays(age)}</span>
                    </Td>
                    <Td className="tabular text-right font-mono whitespace-nowrap">{formatMoney(l.value)}</Td>
                    <Td className="tabular text-right font-mono whitespace-nowrap text-muted">
                      <span title={formatDateTime(l.receivedAt)}>{formatRelative(l.receivedAt)}</span>
                    </Td>
                  </tr>
                );
              })}
            </tbody>
          </Table>
          <div className="flex items-center justify-between px-2.5 py-3 text-sm text-muted">
            <span className="tabular">
              {plural(total, "lead", "leads")} · página {page} de {pagesTotal}
            </span>
            <span className="flex gap-3">
              {page > 1 ? (
                <Link href={qs(page - 1)} className="hover:text-fg">
                  ← Anterior
                </Link>
              ) : null}
              {page < pagesTotal ? (
                <Link href={qs(page + 1)} className="hover:text-fg">
                  Próxima →
                </Link>
              ) : null}
            </span>
          </div>
        </>
      )}
      <p className="mt-2 text-sm text-muted">
        <Termo id="mql">MQL</Termo> é o lead com perfil de compra; <Termo id="sql">SQL</Termo>, o que vendas aceitou
        atender. A conversão conta os leads recebidos no período, até onde chegaram hoje.
      </p>
    </>
  );
}
