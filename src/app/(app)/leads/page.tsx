import Link from "next/link";
import type { Metadata } from "next";
import { requireAuth } from "@/server/auth/next";
import { can } from "@/server/authz/permissions";
import { listClients } from "@/server/services/clients";
import {
  funnelSummary,
  LEAD_SORTS,
  listLeads,
  type FunnelSummary,
  type LeadListItem,
  type LeadSortKey,
} from "@/server/services/leads";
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
  SortTh,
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
import { BulkBar, SelectableItem, SelectableRow, SelectAll, SelectBox, Selection } from "@/components/selection";
import { nextDir, parseSort, type Sort } from "@/lib/sort";
import { bulkDeleteLeadsAction, bulkLeadsAction } from "./actions";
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
  ordem?: string;
  dir?: string;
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

/** Lead ainda em aberto e parado na mesma etapa. */
const isStale = (l: LeadListItem) =>
  (l.stage === "lead" || l.stage === "mql" || l.stage === "sql") && daysSince(l.stageChangedAt) >= STALE_DAYS;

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
  const sort: Sort<LeadSortKey> = parseSort(LEAD_SORTS, sp) ?? { key: "recebido", dir: "desc" };
  const [{ items, total, pageSize }, funnel] = await Promise.all([
    listLeads(auth, { ...filters, stage, search, page, sort }),
    funnelSummary(auth, filters),
  ]);
  const manage = can(auth.role, "leads.manage");
  const filtered = Boolean(stage || search || Object.values(filters).some(Boolean));
  const pagesTotal = Math.max(1, Math.ceil(total / pageSize));
  const imported = /^\d{1,5}$/.test(sp.importados ?? "") ? Number(sp.importados) : 0;
  const qs = (p: number, s: Sort<LeadSortKey> = sort) => {
    const u = new URLSearchParams();
    for (const [k, v] of Object.entries({
      cliente: clientId,
      etapa: stage,
      origem: filters.source,
      responsavel: filters.ownerId,
      pagina_destino: filters.landingPageId,
      periodo: days ? String(days) : undefined,
      q: search,
      ordem: s.key === "recebido" && s.dir === "desc" ? undefined : s.key,
      dir: s.key === "recebido" && s.dir === "desc" ? undefined : s.dir,
      pagina: p > 1 ? String(p) : undefined,
    }))
      if (v) u.set(k, v);
    const query = u.toString();
    return query ? `/leads?${query}` : "/leads";
  };
  const sortHref = (k: LeadSortKey) => qs(1, { key: k, dir: nextDir(LEAD_SORTS, sort, k) });
  const canDelete = can(auth.role, "leads.delete");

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
      <FilterForm className="mb-4 grid grid-cols-2 gap-2 lg:grid-cols-4" action="/leads" role="search">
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
        {sp.ordem ? (
          <>
            <input type="hidden" name="ordem" value={sort.key} />
            <input type="hidden" name="dir" value={sort.dir} />
          </>
        ) : null}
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
        <Selection ids={items.map((l) => l.id)}>
          {manage ? (
            <BulkBar
              noun={["lead", "leads"]}
              onApply={bulkLeadsAction}
              onDelete={canDelete ? bulkDeleteLeadsAction : undefined}
              deleteNote="Os dados e o histórico também serão apagados."
              groups={[
                {
                  label: "Mover para",
                  options: LEAD_STAGES.map((s) => ({
                    value: `etapa:${s}`,
                    label: STAGE_LABELS[s],
                    ...(s === "perdido" ? { ask: { type: "text" as const, label: "Motivo da perda" } } : {}),
                  })),
                },
                {
                  label: "Passar para",
                  options: [
                    ...members.map((m) => ({ value: `resp:${m.id}`, label: clientId ? m.name : "Mim" })),
                    { value: "resp:none", label: "Ninguém" },
                  ],
                },
              ]}
            />
          ) : null}
          {/* Celular: o essencial de cada lead, sem rolagem lateral. A etapa muda na tela do lead ou em lote. */}
          <ul className="divide-y divide-line border-y border-line md:hidden">
            {items.map((l) => (
              <SelectableItem key={l.id} id={l.id}>
                {manage ? <SelectBox id={l.id} label={`Selecionar ${l.name} (lista)`} className="mt-0.5" /> : null}
                <div className="min-w-0 flex-1">
                  <div className="flex items-baseline justify-between gap-3">
                    <Link href={`/leads/${l.id}`} className="min-w-0 truncate font-medium text-fg">
                      {l.name}
                    </Link>
                    <span className="tabular shrink-0 font-mono text-fg">{formatMoney(l.value)}</span>
                  </div>
                  <p className="mt-0.5 truncate text-sm text-muted">
                    {[clientId ? null : l.clientName, SOURCE_LABELS[l.source], l.ownerName].filter(Boolean).join(" · ")}
                  </p>
                  <div className="mt-1.5 flex items-center justify-between gap-3 text-sm">
                    <Dot tone={STAGE_TONES[l.stage]}>{STAGE_LABELS[l.stage]}</Dot>
                    <span className={isStale(l) ? "text-warn" : "text-muted"}>
                      {formatDays(daysSince(l.stageChangedAt))} na etapa
                    </span>
                  </div>
                </div>
              </SelectableItem>
            ))}
          </ul>
          <div className="max-md:hidden">
            <Table>
              <thead>
                <tr>
                  {manage ? (
                    <Th className="w-9 pr-0">
                      <SelectAll />
                    </Th>
                  ) : null}
                  <SortTh column="nome" sort={sort} href={sortHref}>
                    Nome
                  </SortTh>
                  <Th scope="col">Contato</Th>
                  {clientId ? null : (
                    <SortTh column="cliente" sort={sort} href={sortHref}>
                      Cliente
                    </SortTh>
                  )}
                  <SortTh column="etapa" sort={sort} href={sortHref}>
                    Etapa
                  </SortTh>
                  <SortTh column="origem" sort={sort} href={sortHref}>
                    Origem
                  </SortTh>
                  <SortTh column="responsavel" sort={sort} href={sortHref}>
                    Responsável
                  </SortTh>
                  <SortTh column="tempo" sort={sort} href={sortHref} className="text-right">
                    Na etapa
                  </SortTh>
                  <SortTh column="valor" sort={sort} href={sortHref} className="text-right">
                    Valor
                  </SortTh>
                  <SortTh column="recebido" sort={sort} href={sortHref} className="text-right">
                    Recebido
                  </SortTh>
                </tr>
              </thead>
              <tbody>
                {items.map((l) => {
                  const age = daysSince(l.stageChangedAt);
                  const stale = isStale(l);
                  return (
                    <SelectableRow key={l.id} id={l.id}>
                      {manage ? (
                        <Td className="w-9 pr-0">
                          <SelectBox id={l.id} label={`Selecionar ${l.name}`} />
                        </Td>
                      ) : null}
                      <Td>
                        <Link
                          href={`/leads/${l.id}`}
                          className="block max-w-56 truncate font-medium text-fg hover:underline"
                          title={l.name}
                        >
                          {l.name}
                        </Link>
                      </Td>
                      <Td className="text-muted">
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
                      <Td className="whitespace-nowrap">
                        {l.ownerName ?? <span className="text-muted">Ninguém</span>}
                      </Td>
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
                    </SelectableRow>
                  );
                })}
              </tbody>
            </Table>
          </div>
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
        </Selection>
      )}
      <p className="mt-2 text-sm text-muted">
        <Termo id="mql">MQL</Termo> é o lead com perfil de compra; <Termo id="sql">SQL</Termo>, o que vendas aceitou
        atender. A conversão conta os leads recebidos no período, até onde chegaram hoje.
      </p>
    </>
  );
}
