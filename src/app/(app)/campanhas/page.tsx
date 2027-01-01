import type { Metadata } from "next";
import { cookies } from "next/headers";
import Link from "next/link";
import { AutoRefresh } from "@/components/ads/auto-refresh";
import { CampaignTable, type Sort, type SortKey } from "@/components/ads/campaign-table";
import { Alert, Badge, EmptyState, LinkButton, PageHeader, Select } from "@/components/ui";
import { AdLaunchList } from "@/components/ads/launch-list";
import { listAdLaunches } from "@/server/services/ads-launches";
import { AdActionList } from "@/components/ads/action-list";
import { listAdActions } from "@/server/services/ads-actions";
import { FilterForm } from "@/components/filter-form";
import { COLUMN_IDS, COLUMNS_COOKIE, parseColumns } from "@/lib/ads/columns";
import { shortDate } from "@/lib/ads/dates";
import { AD_PLATFORMS, isAdPlatform, PLATFORM_INFO } from "@/lib/ads/platforms";
import { VERDICT_LABELS, VERDICTS, type Verdict } from "@/lib/ads/verdict";
import { plural } from "@/lib/text";
import { requireAuth } from "@/server/auth/next";
import { can } from "@/server/authz/permissions";
import { listAdAccounts, type AdAccount } from "@/server/services/ads-accounts";
import {
  isPeriod,
  linkedPlatforms,
  listCampaigns,
  PERIOD_LABELS,
  PERIODS,
  type CampaignRow,
} from "@/server/services/ads-campaigns";
import { adsConnectionState, nextConnectionStep } from "@/server/services/ads-connections";
import { listClients } from "@/server/services/clients";
import { ColumnPicker } from "./column-picker";

export const metadata: Metadata = { title: "Campanhas" };

const PAGE_SIZE = 50;
const SORT_KEYS: readonly string[] = ["campanha", "cliente", "veredito", ...COLUMN_IDS];
/** Texto começa de A a Z; número, do maior para o menor. */
const FIRST_DIR = (key: SortKey): Sort["dir"] =>
  key === "campanha" || key === "cliente" || key === "veredito" ? "asc" : "desc";

function sortValue(r: CampaignRow, key: SortKey): string | number | null {
  switch (key) {
    case "campanha":
      return r.name;
    case "cliente":
      return r.clientName;
    case "veredito":
      return VERDICTS.indexOf(r.verdict);
    case "gasto":
      return r.totals.spend;
    case "resultados":
      return r.totals.results;
    case "cpa":
      return r.totals.cpa;
    case "meta":
      return r.goal?.targetCostPerResult ?? r.goal?.targetRoas ?? null;
    case "tendencia":
      return r.trendPct;
    case "roas":
      return r.totals.conversionValue > 0 ? r.totals.roas : null;
    case "ctr":
      return r.totals.ctr;
    case "cpc":
      return r.totals.cpc;
    case "cpm":
      return r.totals.cpm;
    case "frequencia":
      return r.frequency;
    case "alcance":
      return r.reach;
    case "atualizado":
      return r.lastSyncedAt;
  }
}

/** Ordena; quem não tem o número fica sempre no fim. */
function sorted(rows: CampaignRow[], sort: Sort): CampaignRow[] {
  const sign = sort.dir === "asc" ? 1 : -1;
  return [...rows].sort((a, b) => {
    const [x, y] = [sortValue(a, sort.key), sortValue(b, sort.key)];
    if (x === null || y === null) return x === y ? 0 : x === null ? 1 : -1;
    return sign * (typeof x === "string" ? x.localeCompare(String(y), "pt-BR") : x - Number(y));
  });
}

type Params = Partial<Record<"cliente" | "plataforma" | "veredito" | "periodo" | "ordem" | "dir" | "pagina", string>>;

export default async function CampaignsPage({ searchParams }: { searchParams: Promise<Params> }) {
  const auth = await requireAuth();
  const sp = await searchParams;
  const clients = await listClients(auth);
  const clientId = clients.some((c) => c.id === sp.cliente) ? sp.cliente : undefined;
  const verdict = (VERDICTS as readonly string[]).includes(sp.veredito ?? "") ? (sp.veredito as Verdict) : undefined;
  const platform = isAdPlatform(sp.plataforma) ? sp.plataforma : undefined;
  const period = isPeriod(sp.periodo) ? sp.periodo : "7";
  const key = SORT_KEYS.includes(sp.ordem ?? "") ? (sp.ordem as SortKey) : null;
  const sort: Sort | undefined = key
    ? { key, dir: sp.dir === "asc" || sp.dir === "desc" ? sp.dir : FIRST_DIR(key) }
    : undefined;

  const [openActions, openLaunches, accounts, rows, connection, platforms, store] = await Promise.all([
    listAdActions(auth, { open: true, clientId }),
    listAdLaunches(auth, { open: true, clientId }),
    listAdAccounts(auth, clientId),
    listCampaigns(auth, { clientId, platform, verdict, period }),
    adsConnectionState(auth),
    linkedPlatforms(auth),
    cookies(),
  ]);
  const columns = parseColumns(store.get(COLUMNS_COOKIE)?.value);
  const ordered = sort ? sorted(rows, sort) : rows;
  const pages = Math.max(1, Math.ceil(ordered.length / PAGE_SIZE));
  const page = Math.min(pages, Math.max(1, Math.floor(Number(sp.pagina) || 1)));
  const visible = ordered.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  const href = (changes: Params) => {
    const q = new URLSearchParams();
    const all: Params = {
      cliente: clientId,
      plataforma: platform,
      veredito: verdict,
      periodo: period === "7" ? undefined : period,
      ordem: sort?.key,
      dir: sort?.dir,
      ...changes,
    };
    for (const [k, v] of Object.entries(all)) if (v) q.set(k, v);
    const s = q.toString();
    return s ? `/campanhas?${s}` : "/campanhas";
  };
  const reading = accounts.some((a) => a.connected && (a.syncStatus === "pending" || a.syncStatus === "syncing"));
  const window = visible[0]?.window;

  return (
    <>
      <PageHeader
        title="Campanhas"
        actions={accounts.length && rows.length ? <ColumnPicker selected={columns} /> : null}
      />
      {reading ? <AutoRefresh /> : null}
      <Problems accounts={accounts} clients={new Map(clients.map((c) => [c.id, c.name]))} />

      {accounts.length === 0 && !clientId ? (
        <FirstStep
          admin={can(auth.role, "ads.connect")}
          connected={connection.connected}
          step={nextConnectionStep(auth, connection)}
          canLink={can(auth.role, "ads.manage")}
          hasClients={clients.length > 0}
        />
      ) : (
        <>
          {openLaunches.length ? (
            <section aria-labelledby="anuncios-novos" className="mb-8">
              <h2 id="anuncios-novos" className="mb-2 text-base font-semibold text-fg">
                Anúncios novos para decidir
              </h2>
              <AdLaunchList items={openLaunches} canApprove={can(auth.role, "ads.approve")} showCreative />
            </section>
          ) : null}
          {openActions.length ? (
            <section aria-labelledby="mudancas" className="mb-8">
              <h2 id="mudancas" className="mb-2 text-base font-semibold text-fg">
                Mudanças para decidir
              </h2>
              <AdActionList items={openActions} canApprove={can(auth.role, "ads.approve")} showCampaign />
            </section>
          ) : null}
          <FilterForm
            className="mb-4 grid gap-2 md:flex md:flex-wrap md:items-center md:[&>select]:w-52"
            action="/campanhas"
            label="Filtros"
          >
            <Select name="cliente" defaultValue={clientId ?? ""} aria-label="Cliente">
              <option value="">Todos os clientes</option>
              {clients
                .filter((c) => c.status !== "archived" || c.id === clientId)
                .map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
            </Select>
            {platforms.length > 1 || platform ? (
              <Select name="plataforma" defaultValue={platform ?? ""} aria-label="Plataforma">
                <option value="">Todas as plataformas</option>
                {AD_PLATFORMS.map((p) => (
                  <option key={p} value={p}>
                    {PLATFORM_INFO[p].name}
                  </option>
                ))}
              </Select>
            ) : null}
            <Select name="veredito" defaultValue={verdict ?? ""} aria-label="Veredito">
              <option value="">Todos os vereditos</option>
              {VERDICTS.map((v) => (
                <option key={v} value={v}>
                  {VERDICT_LABELS[v]}
                </option>
              ))}
            </Select>
            <Select name="periodo" defaultValue={period} aria-label="Período">
              {PERIODS.map((p) => (
                <option key={p} value={p}>
                  {PERIOD_LABELS[p]}
                </option>
              ))}
            </Select>
            {sort ? (
              <>
                <input type="hidden" name="ordem" value={sort.key} />
                <input type="hidden" name="dir" value={sort.dir} />
              </>
            ) : null}
            {visible.some((r) => r.isDemo) ? <Badge className="justify-self-start">Dados de demonstração</Badge> : null}
          </FilterForm>

          {visible.length ? (
            <>
              {window?.days === 0 ? (
                <p className="mb-4 text-base text-muted">
                  O mês começou hoje: ainda não há dia completo para somar. O veredito usa os dias anteriores.
                </p>
              ) : null}
              <CampaignTable
                rows={visible}
                columns={columns}
                showClient={!clientId}
                sort={sort ?? { key: "veredito", dir: "asc" }}
                sortHref={(k) =>
                  href({
                    ordem: k,
                    dir: (sort?.key ?? "veredito") === k ? (sort?.dir === "desc" ? "asc" : "desc") : FIRST_DIR(k),
                  })
                }
              />
              <div className="mt-3 flex flex-wrap items-center justify-between gap-3 text-sm text-muted">
                <p className="tabular">
                  {plural(rows.length, "campanha", "campanhas")}
                  {window?.days ? ` · ${shortDate(window.since)} a ${shortDate(window.until)}, sem contar hoje` : ""}
                  {" · o período não muda o veredito"}
                </p>
                {pages > 1 ? (
                  <nav aria-label="Páginas" className="flex items-center gap-3">
                    {page > 1 ? (
                      <Link href={href({ pagina: String(page - 1) })} className="hover:text-fg">
                        Anterior
                      </Link>
                    ) : null}
                    <span className="tabular">
                      {page} de {pages}
                    </span>
                    {page < pages ? (
                      <Link href={href({ pagina: String(page + 1) })} className="hover:text-fg">
                        Próxima
                      </Link>
                    ) : null}
                  </nav>
                ) : null}
              </div>
            </>
          ) : accounts.length === 0 ? (
            <EmptyState
              title="Este cliente ainda não tem conta de anúncios."
              description={can(auth.role, "ads.manage") ? undefined : "Peça para a equipe ligar uma na aba Tráfego."}
              action={<LinkButton href={`/clientes/${clientId}?aba=trafego`}>Abrir a aba Tráfego</LinkButton>}
            />
          ) : verdict ? (
            <EmptyState
              title={`Nenhuma campanha com veredito ${VERDICT_LABELS[verdict]} neste filtro.`}
              action={
                <LinkButton variant="secondary" href={href({ veredito: undefined })}>
                  Ver todos os vereditos
                </LinkButton>
              }
            />
          ) : platform ? (
            <EmptyState
              title={`Nenhuma campanha do ${PLATFORM_INFO[platform].name} neste filtro.`}
              action={
                <LinkButton variant="secondary" href={href({ plataforma: undefined })}>
                  Ver todas as plataformas
                </LinkButton>
              }
            />
          ) : reading ? (
            <EmptyState
              title="Lendo as campanhas pela primeira vez."
              description="São 90 dias de números; costuma levar alguns minutos. Esta tela se atualiza sozinha."
            />
          ) : (
            <EmptyState
              title="Nenhuma campanha ativa ou com gasto neste período."
              action={
                period === "28" ? undefined : (
                  <LinkButton variant="secondary" href={href({ periodo: "28" })}>
                    Ver os últimos 28 dias
                  </LinkButton>
                )
              }
            />
          )}
        </>
      )}
    </>
  );
}

/** Contas que pararam de atualizar, com o motivo e onde resolver. */
function Problems({ accounts, clients }: { accounts: AdAccount[]; clients: Map<string, string> }) {
  const broken = accounts.filter((a) => !a.isDemo && (!a.connected || a.syncStatus === "error"));
  if (broken.length === 0) return null;
  return (
    <ul className="mb-4">
      {broken.slice(0, 5).map((a) => (
        <li key={a.id}>
          <Alert tone="danger" title={`${clients.get(a.clientId) ?? "Cliente"}: números parados`}>
            {a.connected
              ? (a.lastError ?? "A última leitura falhou.")
              : `A conexão com ${PLATFORM_INFO[a.platform].the} caiu. A administração precisa conectar de novo em Integrações.`}{" "}
            <Link href={`/clientes/${a.clientId}?aba=trafego`} className="text-accent hover:underline">
              Ver conta
            </Link>
          </Alert>
        </li>
      ))}
    </ul>
  );
}

/** Tela vazia: um passo só, o próximo. */
function FirstStep({
  admin,
  connected,
  step,
  canLink,
  hasClients,
}: {
  admin: boolean;
  connected: boolean;
  step: string;
  canLink: boolean;
  hasClients: boolean;
}) {
  if (!connected)
    return (
      <EmptyState
        title="Nenhuma campanha por aqui ainda."
        description={step}
        action={admin ? <LinkButton href="/integracoes#campanhas">Conectar em Integrações</LinkButton> : undefined}
      />
    );
  if (!canLink)
    return (
      <EmptyState
        title="Nenhuma conta de anúncios ligada."
        description="Peça para a equipe ligar a conta na aba Tráfego do cliente."
      />
    );
  return (
    <EmptyState
      title="A conexão está pronta. Falta ligar as contas."
      description={hasClients ? step : "Cadastre o primeiro cliente e ligue a conta de anúncios dele."}
      action={<LinkButton href="/clientes">Abrir Clientes</LinkButton>}
    />
  );
}
