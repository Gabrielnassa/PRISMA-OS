import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { AutoRefresh } from "@/components/ads/auto-refresh";
import { DailyChart } from "@/components/ads/daily-chart";
import { SyncButton } from "@/components/ads/sync-button";
import { Term } from "@/components/ads/term";
import { Thumb } from "@/components/ads/thumb";
import { VerdictDot } from "@/components/ads/verdict-dot";
import {
  Alert,
  Badge,
  Dot,
  EmptyState,
  LinkButton,
  PageHeader,
  SectionTitle,
  Stat,
  StatGroup,
  Table,
  Td,
  Th,
  cx,
  formatDateTime,
  formatRelative,
} from "@/components/ui";
import { columnHelp, CPL_HELP } from "@/lib/ads/columns";
import { previousWindow, shortDate, windowLabel } from "@/lib/ads/dates";
import { formatChange, formatCount, formatDecimal, formatMoney, formatPercent, formatRoas } from "@/lib/ads/format";
import { changePct, ratio } from "@/lib/ads/metrics";
import { PLATFORM_INFO } from "@/lib/ads/platforms";
import { costLabel, deliveryLabel, OBJECTIVE_LABELS, RESULT_LABELS, resultCount } from "@/lib/ads/results";
import { ACTION_LABELS, type Signal } from "@/lib/ads/verdict";
import { requireAuth } from "@/server/auth/next";
import { providerStatus } from "@/server/ai/gateway";
import { can } from "@/server/authz/permissions";
import { NotFoundError } from "@/server/errors";
import { listAdAccounts } from "@/server/services/ads-accounts";
import {
  getCampaign,
  isPeriod,
  PERIOD_LABELS,
  PERIODS,
  type BreakdownRow,
  type CampaignDetail,
  type SearchPanel,
} from "@/server/services/ads-campaigns";
import { DIAGNOSIS_STATUS_LABELS, type Diagnosis } from "@/server/services/ads-diagnoses";
import { AdActionList } from "@/components/ads/action-list";
import { listAdActions } from "@/server/services/ads-actions";
import { listCreatives } from "@/server/services/creatives";
import { plural } from "@/lib/text";
import { ChangeForm } from "./change-form";
import { DiagnosisActions, ExplainButton } from "./diagnosis-panel";

export const metadata: Metadata = { title: "Campanha" };

const NUMBER = "tabular text-right font-mono whitespace-nowrap";
const SIGNAL_TONE = { good: "success", warn: "warning", bad: "danger", info: "neutral" } as const;

export default async function CampaignPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ periodo?: string }>;
}) {
  const auth = await requireAuth();
  const { id } = await params;
  const { periodo } = await searchParams;
  const period = isPeriod(periodo) ? periodo : "7";
  const detail = await getCampaign(auth, id, period).catch((err) => {
    if (err instanceof NotFoundError) notFound();
    throw err;
  });
  const { campaign: c, diagnosis, history, evaluation } = detail;
  const account = (await listAdAccounts(auth, c.clientId)).find((a) => a.id === c.accountId);
  const canManage = can(auth.role, "ads.manage");
  const changes = await listAdActions(auth, { campaignId: c.id });
  const { total: creatives } = await listCreatives(auth, { campaignId: c.id });
  const provider = await providerStatus(auth.organizationId, "traffic.diagnosis");
  const reading = account?.connected && (account.syncStatus === "pending" || account.syncStatus === "syncing");
  const cost = costLabel(c.resultType);
  const platform = PLATFORM_INFO[c.platform];
  return (
    <>
      <PageHeader
        eyebrow={
          <Link href="/campanhas" className="hover:text-fg">
            Campanhas
          </Link>
        }
        title={c.name}
        actions={canManage && account?.connected && !reading ? <SyncButton accountId={c.accountId} /> : null}
      />
      {reading ? <AutoRefresh /> : null}
      <p className="mb-5 flex flex-wrap items-center gap-x-2 gap-y-1 text-base text-muted">
        <Link href={`/clientes/${c.clientId}?aba=trafego`} className="text-fg hover:underline">
          {c.clientName}
        </Link>
        <Fact>{platform.name}</Fact>
        <Fact>{deliveryLabel(c.effectiveStatus)}</Fact>
        {c.objective ? <Fact>{OBJECTIVE_LABELS[c.objective] ?? c.objective}</Fact> : null}
        {c.dailyBudget !== null ? <Fact>{formatMoney(c.dailyBudget, c.currency)} por dia</Fact> : null}
        <Fact>
          <span title={formatDateTime(c.lastSyncedAt)}>
            {reading ? "atualizando agora" : `atualizado ${formatRelative(c.lastSyncedAt)}`}
          </span>
        </Fact>
        {c.isDemo ? <Badge>Dados de demonstração</Badge> : null}
      </p>
      {account && !account.isDemo && (!account.connected || account.syncStatus === "error") ? (
        <div className="mb-5">
          <Alert tone="danger" title="Números parados">
            {account.connected
              ? (account.lastError ?? "A última leitura falhou.")
              : `A conexão com ${platform.the} caiu. A administração precisa conectar de novo em Integrações.`}
          </Alert>
        </div>
      ) : null}

      <div className="grid items-start gap-x-10 gap-y-8 border-y border-line py-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,24rem)]">
        <section aria-labelledby="veredito">
          <h2 id="veredito" className="mb-1 flex items-baseline gap-2 text-base font-semibold text-fg">
            <span className="sr-only">Veredito:</span>
            <VerdictDot verdict={c.verdict} />
          </h2>
          <p className="max-w-2xl text-base text-fg">{c.summary}</p>
          <p className="mt-1 text-sm text-muted">
            Avaliado com os números de {windowLabel(evaluation.numbers.window)}, sem contar hoje.
          </p>
          {evaluation.signals.length ? (
            <ul className="mt-4 divide-y divide-line border-t border-line">
              {(diagnosis?.signals ?? evaluation.signals).map((s, i) => (
                <SignalRow key={i} signal={s} />
              ))}
            </ul>
          ) : null}
        </section>
        {diagnosis ? (
          <Recommendation
            diagnosis={diagnosis}
            canManage={canManage}
            changeHint={
              c.isDemo
                ? null
                : c.platform === "meta"
                  ? "use Mudar na Meta, logo abaixo"
                  : `abra ${platform.manager}: no Prisma ela é só leitura`
            }
            wasting={
              c.verdict === "ruim"
                ? []
                : detail.ads.filter((a) => a.verdict === "ruim" && a.effectiveStatus === "ACTIVE")
            }
            canCreate={can(auth.role, "content.create")}
            campaignId={c.id}
            creatives={creatives}
            ai={{ ready: provider.configured, demo: provider.isDemo }}
          />
        ) : null}
      </div>

      {(canManage && account && !account.isDemo && c.platform === "meta") || changes.length ? (
        <section aria-labelledby="mudar" className="mt-8">
          <h2 id="mudar" className="mb-3 text-base font-semibold text-fg">
            Mudar na Meta
          </h2>
          {canManage && account && !account.isDemo ? (
            account.canChange ? (
              <ChangeForm
                currency={c.currency}
                canApply={can(auth.role, "ads.approve")}
                targets={[{ ...c, level: "campaign" as const }, ...detail.adsets, ...detail.ads].map((t) => ({
                  id: t.id,
                  level: t.level,
                  name: t.name,
                  paused: t.effectiveStatus === "PAUSED",
                  dailyBudget: t.dailyBudget,
                }))}
              />
            ) : (
              <p className="max-w-2xl text-base text-muted">
                A conexão com a Meta é só de leitura. Para pausar, religar ou mudar a verba por aqui, a administração
                entra de novo em Integrações, Meta Ads, com a opção de permitir mudanças.
              </p>
            )
          ) : null}
          {changes.length ? (
            <div className="mt-6">
              <AdActionList items={changes} canApprove={can(auth.role, "ads.approve")} />
            </div>
          ) : null}
        </section>
      ) : null}

      <nav aria-label="Período" className="mt-8 mb-6 flex flex-wrap gap-x-5 gap-y-1 text-base">
        {PERIODS.map((p) => (
          <Link
            key={p}
            href={`/campanhas/${c.id}?periodo=${p}`}
            scroll={false}
            aria-current={p === period ? "true" : undefined}
            className={p === period ? "font-medium text-fg" : "text-muted hover:text-fg"}
          >
            {PERIOD_LABELS[p]}
          </Link>
        ))}
      </nav>

      {c.window.days === 0 ? (
        <EmptyState
          title="O mês começou hoje: ainda não há dia completo."
          action={
            <LinkButton variant="secondary" href={`/campanhas/${c.id}?periodo=14`}>
              Ver os últimos 14 dias
            </LinkButton>
          }
        />
      ) : (
        <div className="flex flex-col gap-10">
          <Numbers detail={detail} />
          <section>
            <SectionTitle>Dia a dia</SectionTitle>
            <DailyChart
              costName={cost}
              axis={{ currency: c.currency }}
              goal={
                c.goal?.targetCostPerResult
                  ? { value: c.goal.targetCostPerResult, text: formatMoney(c.goal.targetCostPerResult, c.currency) }
                  : null
              }
              days={dailyRows(detail).map(({ results: _results, ...d }) => d)}
            />
            <details className="mt-3">
              <summary className="cursor-pointer text-base text-accent hover:underline">Ver em tabela</summary>
              <div className="mt-3 max-w-xl">
                <Table>
                  <thead>
                    <tr>
                      <Th scope="col">Dia</Th>
                      <Th scope="col" className="text-right">
                        Gasto
                      </Th>
                      <Th scope="col" className="text-right">
                        Resultados
                      </Th>
                      <Th scope="col" className="text-right">
                        {cost}
                      </Th>
                    </tr>
                  </thead>
                  <tbody>
                    {dailyRows(detail).map((d) => (
                      <tr key={d.date}>
                        <Td className="tabular font-mono">{d.label}</Td>
                        <Td className={NUMBER}>{d.spendText}</Td>
                        <Td className={NUMBER}>{d.results}</Td>
                        <Td className={NUMBER}>{d.costText}</Td>
                      </tr>
                    ))}
                  </tbody>
                </Table>
              </div>
            </details>
          </section>
          {detail.search ? <SearchSection search={detail.search} currency={c.currency} /> : null}
          <Breakdown detail={detail} />
          {history.length ? <History rows={history} /> : null}
        </div>
      )}
    </>
  );
}

function Fact({ children }: { children: ReactNode }) {
  return (
    <>
      <span aria-hidden className="text-faint">
        ·
      </span>
      <span>{children}</span>
    </>
  );
}

function SignalRow({ signal }: { signal: Signal }) {
  return (
    <li className="py-2.5">
      <Dot tone={SIGNAL_TONE[signal.tone]} className="font-medium whitespace-normal">
        {signal.title}
      </Dot>
      <p className="mt-0.5 pl-3.5 text-base text-muted">{signal.detail}</p>
    </li>
  );
}

function Recommendation({
  diagnosis: d,
  canManage,
  changeHint,
  wasting,
  canCreate,
  campaignId,
  creatives,
  ai,
}: {
  diagnosis: Diagnosis;
  canManage: boolean;
  /** Onde mudar a campanha; nulo na conta de demonstração, que não muda. */
  changeHint: string | null;
  /** Anúncios ligados que vão mal dentro de uma campanha que não está ruim. */
  wasting: BreakdownRow[];
  canCreate: boolean;
  campaignId: string;
  /** Quantos criativos em uso já saíram desta campanha. */
  creatives: number;
  ai: { ready: boolean; demo: boolean };
}) {
  const create = (idea?: number) => `/criar?campanha=${d.id}${idea === undefined ? "" : `&ideia=${idea}`}`;
  return (
    <section aria-labelledby="recomendacao" className="flex flex-col gap-4">
      <div>
        <h2 id="recomendacao" className="mb-1 text-base font-semibold text-fg">
          O que fazer: {ACTION_LABELS[d.action].toLowerCase()}
        </h2>
        <p className="text-base text-fg">{d.recommendation}</p>
        {wasting.length ? (
          <div className="mt-3">
            <p className="text-base font-medium text-fg">
              Antes, pause {wasting.length === 1 ? "este anúncio" : "estes anúncios"}:
            </p>
            <ul className="mt-1 list-disc pl-5 text-base text-muted">
              {wasting.slice(0, 3).map((a) => (
                <li key={a.id}>
                  <span className="text-fg">{a.name}</span>: {a.summary}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        {d.status !== "open" ? (
          <p className="mt-2 text-sm text-muted">
            {DIAGNOSIS_STATUS_LABELS[d.status]}
            {d.actedByName ? ` por ${d.actedByName}` : ""}, {formatRelative(d.actedAt)}
          </p>
        ) : null}
      </div>
      <div className="flex flex-wrap items-start gap-2">
        {canManage ? <DiagnosisActions diagnosisId={d.id} handled={d.status !== "open"} /> : null}
        {canCreate && !d.ai?.ideas.length && (d.action === "trocar_criativo" || d.verdict === "boa") ? (
          <LinkButton size="sm" variant="secondary" href={create()}>
            Criar peça com esta ideia
          </LinkButton>
        ) : null}
        {canCreate ? (
          <LinkButton size="sm" variant="secondary" href={`/criativos/novo?campanha=${campaignId}`}>
            Criar anúncios novos
          </LinkButton>
        ) : null}
      </div>
      {creatives ? (
        <Link href={`/criativos?campanha=${campaignId}`} className="text-base text-accent hover:underline">
          Ver {plural(creatives, "criativo", "criativos")} desta campanha
        </Link>
      ) : null}
      {canManage ? (
        <p className="text-sm text-muted">
          Feito e Descartar só registram a decisão aqui.{" "}
          {changeHint
            ? `Para mudar a campanha, ${changeHint}.`
            : "Esta campanha é de demonstração: não há o que mudar na plataforma."}
        </p>
      ) : null}
      {d.ai ? (
        <div className="border-t border-line pt-4">
          <h3 className="mb-1 flex flex-wrap items-center gap-2 text-base font-semibold text-fg">
            Explicação da IA {d.ai.isDemo ? <Badge tone="warning">Demonstração</Badge> : null}
          </h3>
          <p className="text-base text-fg">{d.ai.explanation}</p>
          {d.ai.actions.length ? (
            <ol className="mt-3 list-decimal space-y-2 pl-5 text-base marker:text-muted">
              {d.ai.actions.map((a) => (
                <li key={a.type}>
                  <span className="font-medium text-fg">
                    {ACTION_LABELS[a.type]}
                    {a.budgetChangePct ? ` em ${formatPercent(a.budgetChangePct)}` : ""}
                  </span>
                  <span className="block text-muted">{a.rationale}</span>
                  <span className="block text-muted">{a.expectedEffect}</span>
                </li>
              ))}
            </ol>
          ) : null}
          {d.ai.ideas.length ? (
            <>
              <h4 className="mt-4 text-base font-medium text-fg">Ideias de criativo</h4>
              <ul className="mt-1 divide-y divide-line">
                {d.ai.ideas.map((idea, i) => (
                  <li key={i} className="py-2.5">
                    <div className="font-medium text-fg">{idea.title}</div>
                    <p className="text-muted">
                      {idea.hook} {idea.brief}
                    </p>
                    {canCreate ? (
                      <Link href={create(i)} className="text-sm text-accent hover:underline">
                        Criar peça com esta ideia
                      </Link>
                    ) : null}
                  </li>
                ))}
              </ul>
            </>
          ) : null}
        </div>
      ) : null}
      {canManage && ai.ready ? <ExplainButton diagnosisId={d.id} again={Boolean(d.ai)} /> : null}
    </section>
  );
}

function Numbers({ detail }: { detail: CampaignDetail }) {
  const { campaign: c } = detail;
  const { totals: now, previous: before } = c;
  const money = (v: number | null) => formatMoney(v, c.currency);
  const cost = costLabel(c.resultType);
  const sale = c.resultType === "purchase" || now.conversionValue > 0;
  type Row = {
    label: string;
    help?: string | null;
    now: number | null;
    before: number | null;
    format: (v: number | null) => string;
    goal?: number | null;
  };
  const rows: Row[] = [
    { label: "Gasto", now: now.spend, before: before.spend, format: money },
    {
      label: `Resultados (${RESULT_LABELS[c.resultType].many})`,
      now: now.results,
      before: before.results,
      format: formatCount,
    },
    {
      label: cost,
      help: cost === "CPL" ? CPL_HELP : columnHelp("cpa"),
      now: now.cpa,
      before: before.cpa,
      format: money,
      goal: c.goal?.targetCostPerResult,
    },
    ...(sale
      ? [
          {
            label: "ROAS",
            help: columnHelp("roas"),
            now: now.roas,
            before: before.roas,
            format: formatRoas,
            goal: c.goal?.targetRoas,
          },
        ]
      : []),
    {
      label: "CTR",
      help: columnHelp("ctr"),
      now: now.ctr,
      before: before.ctr,
      format: (v) => formatPercent(v, 2),
    },
    { label: "CPC", help: columnHelp("cpc"), now: now.cpc, before: before.cpc, format: money },
    { label: "CPM", help: columnHelp("cpm"), now: now.cpm, before: before.cpm, format: money },
    // O Google não informa pessoas únicas.
    ...(c.platform === "google"
      ? []
      : [
          { label: "Alcance", help: columnHelp("alcance"), now: c.reach, before: null, format: formatCount },
          {
            label: "Frequência",
            help: columnHelp("frequencia"),
            now: c.reach ? ratio(now.impressions, c.reach) : null,
            before: null,
            format: (v: number | null) => formatDecimal(v, 2),
          },
        ]),
  ];
  return (
    <section>
      <SectionTitle>Números</SectionTitle>
      <Table>
        <thead>
          <tr>
            <Th scope="col">Métrica</Th>
            <Th scope="col" className="text-right">
              {windowLabel(c.window)}
            </Th>
            <Th scope="col" className="text-right">
              {windowLabel(previousWindow(c.window))}
            </Th>
            <Th scope="col" className="text-right">
              Variação
            </Th>
            <Th scope="col" className="text-right">
              Meta
            </Th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.label} className="hover:bg-surface">
              <th scope="row" className="h-[34px] border-b border-line px-2.5 py-1.5 text-left font-normal text-fg">
                {r.help ? (
                  <Term id={`numero-${r.label}`} help={r.help}>
                    {r.label}
                  </Term>
                ) : (
                  r.label
                )}
              </th>
              <Td className={NUMBER}>{r.format(r.now)}</Td>
              <Td className={cx(NUMBER, "text-muted")}>{r.format(r.before)}</Td>
              <Td className={NUMBER}>{formatChange(changePct(r.now, r.before))}</Td>
              <Td className={cx(NUMBER, "text-muted")}>{r.goal ? r.format(r.goal) : "—"}</Td>
            </tr>
          ))}
        </tbody>
      </Table>
    </section>
  );
}

function dailyRows({ campaign: c, daily }: CampaignDetail) {
  return daily.map(({ date, metrics: m }) => {
    const cost = m ? ratio(m.spend, m.results) : null;
    return {
      date,
      label: shortDate(date),
      spend: m?.spend ?? null,
      spendText: formatMoney(m?.spend, c.currency),
      cost,
      costText: formatMoney(cost, c.currency),
      resultsText: m ? resultCount(m.results, c.resultType) : "—",
      results: formatCount(m?.results),
    };
  });
}

const TERM_STATUS: Record<string, string> = {
  ADDED: "Palavra-chave",
  EXCLUDED: "Negativado",
  ADDED_EXCLUDED: "Negativado",
};

/** Pesquisa do Google: quanto das buscas a campanha pega e o que as pessoas digitaram. */
function SearchSection({ search: { share, terms }, currency }: { search: SearchPanel; currency: string }) {
  if (!share && !terms) return null;
  const money = (v: number | null) => formatMoney(v, currency);
  return (
    <section>
      <SectionTitle>Pesquisa do Google</SectionTitle>
      {share ? (
        <StatGroup>
          <Stat
            label="Presença nas buscas"
            value={formatPercent(share.share)}
            hint="das vezes em que o anúncio podia aparecer"
          />
          <Stat label="Perdido por verba" value={formatPercent(share.lostBudget)} hint="a verba do dia acabou" />
          <Stat
            label="Perdido por classificação"
            value={formatPercent(share.lostRank)}
            hint="lance, qualidade do anúncio e página"
          />
        </StatGroup>
      ) : null}
      {terms ? (
        <>
          <p className="mt-6 mb-3 max-w-2xl text-base text-muted">
            O que as pessoas buscaram, de {shortDate(terms.since)} a {shortDate(terms.until)}.
            {terms.wastedTerms
              ? ` ${plural(terms.wastedTerms, "termo custou", "termos custaram")} ${money(terms.wasted)} sem nenhuma conversão: veja quais não têm a ver com o cliente e negative no Google Ads.`
              : " Todos os termos que gastaram trouxeram conversão."}
          </p>
          <Table>
            <thead>
              <tr>
                <Th scope="col">Termo buscado</Th>
                <Th scope="col">Situação</Th>
                <Th scope="col" className="text-right">
                  Gasto
                </Th>
                <Th scope="col" className="text-right">
                  Cliques
                </Th>
                <Th scope="col" className="text-right">
                  Conversões
                </Th>
                <Th scope="col" className="text-right">
                  Custo por conversão
                </Th>
              </tr>
            </thead>
            <tbody>
              {terms.rows.map((t) => (
                <tr key={t.term} className="hover:bg-surface">
                  <Td className="min-w-56">{t.term}</Td>
                  <Td className="whitespace-nowrap text-muted">{TERM_STATUS[t.status] ?? "—"}</Td>
                  <Td className={NUMBER}>{money(t.spend)}</Td>
                  <Td className={NUMBER}>{formatCount(t.clicks)}</Td>
                  <Td className={NUMBER}>{formatCount(t.conversions)}</Td>
                  <Td className={NUMBER}>{money(t.costPerConversion)}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
          {terms.total > terms.rows.length ? (
            <p className="mt-2 text-sm text-muted">
              Os {terms.rows.length} que mais gastaram, de {formatCount(terms.total)} termos.
            </p>
          ) : null}
        </>
      ) : null}
    </section>
  );
}

function Breakdown({ detail: { campaign: c, adsets, ads } }: { detail: CampaignDetail }) {
  const cost = costLabel(c.resultType);
  const { group } = PLATFORM_INFO[c.platform];
  const hasReach = c.platform !== "google";
  const shown = (r: BreakdownRow) =>
    r.totals.spend > 0 || ["ACTIVE", "DISAPPROVED", "WITH_ISSUES"].includes(r.effectiveStatus ?? "");
  const groups = adsets
    .filter(shown)
    .map((s) => ({ adset: s, ads: ads.filter((a) => a.parentId === s.id && shown(a)) }));
  const cells = (r: BreakdownRow) => (
    <>
      <Td className="whitespace-nowrap">
        <VerdictDot verdict={r.verdict} title={r.summary} />
      </Td>
      <Td className="whitespace-nowrap text-muted">
        {r.level === "adset" && r.learningStage === "LEARNING" ? "Em aprendizado" : deliveryLabel(r.effectiveStatus)}
      </Td>
      <Td className={NUMBER}>{formatMoney(r.totals.spend, c.currency)}</Td>
      <Td className={NUMBER}>{formatCount(r.totals.results)}</Td>
      <Td className={NUMBER}>{formatMoney(r.totals.cpa, c.currency)}</Td>
      <Td className={NUMBER}>{formatPercent(r.totals.ctr, 2)}</Td>
      {hasReach ? <Td className={NUMBER}>{formatDecimal(r.frequency, 2)}</Td> : null}
    </>
  );
  return (
    <section>
      <SectionTitle>{group.many === "conjuntos" ? "Conjuntos e anúncios" : "Grupos e anúncios"}</SectionTitle>
      {groups.length === 0 ? (
        <EmptyState title={`Nenhum ${group.one} ativo ou com gasto neste período.`} />
      ) : (
        <Table>
          <thead>
            <tr>
              <Th scope="col">Nome</Th>
              <Th scope="col">Veredito</Th>
              <Th scope="col">Entrega</Th>
              <Th scope="col" className="text-right">
                Gasto
              </Th>
              <Th scope="col" className="text-right">
                Resultados
              </Th>
              <Th scope="col" className="text-right">
                {cost}
              </Th>
              <Th scope="col" className="text-right">
                CTR
              </Th>
              {hasReach ? (
                <Th scope="col" className="text-right">
                  Frequência
                </Th>
              ) : null}
            </tr>
          </thead>
          {groups.map(({ adset, ads: inside }) => (
            <tbody key={adset.id}>
              <tr className="hover:bg-surface">
                <th
                  scope="rowgroup"
                  className="h-[34px] min-w-56 border-b border-line px-2.5 py-1.5 text-left font-medium text-fg"
                >
                  {adset.name}
                </th>
                {cells(adset)}
              </tr>
              {inside.map((ad) => (
                <tr key={ad.id} className="hover:bg-surface">
                  <th scope="row" className="min-w-56 border-b border-line py-1.5 pr-2.5 pl-6 text-left font-normal">
                    <span className="flex items-center gap-2.5">
                      <Thumb src={ad.thumbnailUrl} />
                      <span className="min-w-0">
                        <span className="block text-fg">{ad.name}</span>
                        {ad.creativeTitle ? <span className="block text-sm text-muted">{ad.creativeTitle}</span> : null}
                      </span>
                    </span>
                  </th>
                  {cells(ad)}
                </tr>
              ))}
            </tbody>
          ))}
        </Table>
      )}
    </section>
  );
}

function History({ rows }: { rows: Diagnosis[] }) {
  return (
    <section>
      <SectionTitle>Histórico</SectionTitle>
      <Table>
        <thead>
          <tr>
            <Th scope="col">Dia</Th>
            <Th scope="col">Veredito</Th>
            <Th scope="col">Resumo</Th>
            <Th scope="col">Recomendação</Th>
            <Th scope="col">Situação</Th>
          </tr>
        </thead>
        <tbody>
          {rows.map((d) => (
            <tr key={d.id} className="hover:bg-surface">
              <Td className="tabular font-mono whitespace-nowrap">{shortDate(d.date)}</Td>
              <Td className="whitespace-nowrap">
                <VerdictDot verdict={d.verdict} />
              </Td>
              <Td className="min-w-64">{d.summary}</Td>
              <Td className="whitespace-nowrap">{ACTION_LABELS[d.action]}</Td>
              <Td className="whitespace-nowrap text-muted">
                {DIAGNOSIS_STATUS_LABELS[d.status]}
                {d.actedByName ? ` por ${d.actedByName}` : ""}
              </Td>
            </tr>
          ))}
        </tbody>
      </Table>
    </section>
  );
}
