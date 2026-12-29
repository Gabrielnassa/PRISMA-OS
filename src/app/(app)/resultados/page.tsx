import Link from "next/link";
import type { Metadata } from "next";
import { requireAuth } from "@/server/auth/next";
import { currentMonth, shiftMonth } from "@/server/services/editorial";
import { getOrganizationResults, MONTHLY_FIELDS, RESULT_METRICS } from "@/server/services/results";
import { MetricTable } from "@/components/results/metric-table";
import { MonthNav } from "@/components/results/month-nav";
import { isMonth, monthSpan, shortMonth } from "@/components/results/months";
import { TrendChart } from "@/components/results/trend-chart";
import { Termo } from "@/components/termo";
import { Alert, EmptyState, LinkButton, PageHeader, SectionTitle, cx } from "@/components/ui";
import { monthLabel } from "@/lib/content/editorial";
import { formatMetric, METRICS, type MetricId } from "@/lib/metrics";
import { plural } from "@/lib/text";
import { ResultTabs } from "./tabs";

export const metadata: Metadata = { title: "Resultados" };

/** Só o que se pode somar entre clientes diferentes (MRR, LTV e NPS de negócios diferentes não se somam). */
const PORTFOLIO = RESULT_METRICS.filter((id) => METRICS[id].acrossClients);

const th =
  "h-8 border-b border-line px-2.5 text-xs font-medium tracking-[0.05em] whitespace-nowrap text-muted uppercase";
const td = "h-[34px] border-b border-line px-2.5 py-1.5";

export default async function ResultsPage({
  searchParams,
}: {
  searchParams: Promise<{ mes?: string; meses?: string; metrica?: string }>;
}) {
  const auth = await requireAuth();
  const sp = await searchParams;
  const now = currentMonth();
  const month = isMonth(sp.mes) && sp.mes <= now && sp.mes >= "2000-01" ? sp.mes : now;
  const span = monthSpan(sp.meses);
  const chosen: MetricId = PORTFOLIO.find((id) => id === sp.metrica) ?? "roi";
  const href = (p: { month?: string; span?: number; metric?: MetricId }) =>
    `/resultados?mes=${p.month ?? month}&meses=${p.span ?? span}&metrica=${p.metric ?? chosen}`;
  const r = await getOrganizationResults(auth, { until: month, months: span });
  const pending = r.clients.filter((c) => c.missing > 0).length;
  return (
    <>
      <PageHeader title="Resultados" />
      <ResultTabs active="resultados" />
      {r.clients.length === 0 ? (
        <EmptyState
          title="Nenhum cliente ativo"
          action={
            <LinkButton href="/clientes" variant="secondary">
              Ver clientes
            </LinkButton>
          }
        />
      ) : (
        <div className="flex flex-col gap-6">
          <MonthNav
            month={month}
            previous={shiftMonth(month, -1)}
            next={month < now ? shiftMonth(month, 1) : null}
            span={span}
            href={href}
          />
          {pending ? (
            <Alert
              tone="warning"
              title={`${plural(pending, "cliente", "clientes")} com números por informar em ${monthLabel(month).toLowerCase()}`}
            >
              Abra o cliente para preencher. Sem o número, a métrica fica em branco.
            </Alert>
          ) : null}
          <section>
            <SectionTitle>Clientes em {monthLabel(month).toLowerCase()}</SectionTitle>
            <div className="relative overflow-x-auto" role="region" aria-label="Métricas por cliente" tabIndex={0}>
              <table className="w-full text-left text-base">
                <thead>
                  <tr>
                    <th scope="col" className={cx(th, "sticky left-0 z-10 bg-bg")}>
                      Cliente
                    </th>
                    <th scope="col" className={cx(th, "text-right")}>
                      Preenchido
                    </th>
                    {RESULT_METRICS.map((id) => (
                      <th key={id} scope="col" className={cx(th, "text-right")}>
                        <Termo id={id}>{METRICS[id].sigla}</Termo>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {r.clients.map((c) => (
                    <tr key={c.clientId}>
                      <th scope="row" className={cx(td, "sticky left-0 z-10 bg-bg font-medium text-fg")}>
                        <Link
                          href={`/clientes/${c.clientId}?aba=resultados&mes=${month}`}
                          className="block max-w-52 truncate hover:underline"
                          title={c.name}
                        >
                          {c.name}
                        </Link>
                      </th>
                      <td className={cx(td, "tabular text-right font-mono", c.missing ? "text-warn" : "text-muted")}>
                        {MONTHLY_FIELDS.length - c.missing}/{MONTHLY_FIELDS.length}
                      </td>
                      {RESULT_METRICS.map((id) => {
                        const m = c.metrics[id];
                        return (
                          <td key={id} className={cx(td, "tabular text-right font-mono whitespace-nowrap text-fg")}>
                            {m.value === null ? (
                              <span className="text-faint" title={m.reason}>
                                <span aria-hidden>—</span>
                                <span className="sr-only">Sem valor. {m.reason}</span>
                              </span>
                            ) : (
                              formatMetric(id, m.value)
                            )}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
          <section>
            <SectionTitle aside="Soma os clientes e só depois divide. MRR, LTV, churn e NPS não se somam entre clientes.">
              Carteira mês a mês
            </SectionTitle>
            <MetricTable
              caption="Métricas da carteira mês a mês"
              metrics={PORTFOLIO}
              months={r.portfolio}
              chosen={chosen}
              chooseHref={(id) => href({ metric: id })}
            />
          </section>
          <section>
            <SectionTitle aside={METRICS[chosen].formula}>
              Evolução da carteira: <Termo id={chosen}>{METRICS[chosen].name}</Termo>
            </SectionTitle>
            <TrendChart
              title={METRICS[chosen].name}
              points={r.portfolio.map((m) => ({
                label: shortMonth(m.month),
                value: m.metrics[chosen].value,
                text: formatMetric(chosen, m.metrics[chosen].value),
              }))}
              format={(v) => formatMetric(chosen, v)}
            />
          </section>
        </div>
      )}
    </>
  );
}
