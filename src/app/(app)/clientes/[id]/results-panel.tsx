import Link from "next/link";
import type { AuthContext } from "@/server/auth/types";
import { can } from "@/server/authz/permissions";
import { currentMonth, shiftMonth } from "@/server/services/editorial";
import { getClientResults, RESULT_METRICS, type MonthlyField, type ResultMetricId } from "@/server/services/results";
import { MetricTable } from "@/components/results/metric-table";
import { MonthNav } from "@/components/results/month-nav";
import { isMonth, monthSpan, shortMonth } from "@/components/results/months";
import { TrendChart } from "@/components/results/trend-chart";
import { Termo } from "@/components/termo";
import { Card, CardHeader, Dot, SectionTitle, type Tone } from "@/components/ui";
import { monthLabel } from "@/lib/content/editorial";
import { formatMetric, INPUT_LABELS, interpretMetric, METRICS, type MetricId } from "@/lib/metrics";
import { plural } from "@/lib/text";
import { ResultsForm } from "./results-form";

const LEVEL: Record<"bad" | "warn" | "good", Tone> = { bad: "danger", warn: "warning", good: "success" };
const brl = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });

export async function ResultsTab({
  auth,
  clientId,
  archived,
  search,
}: {
  auth: AuthContext;
  clientId: string;
  archived: boolean;
  search: { mes?: string; meses?: string; metrica?: string };
}) {
  const now = currentMonth();
  const month = isMonth(search.mes) && search.mes <= now && search.mes >= "2000-01" ? search.mes : now;
  const span = monthSpan(search.meses);
  const chosen: ResultMetricId = RESULT_METRICS.find((id) => id === search.metrica) ?? "roi";
  const href = (p: { month?: string; span?: number; metric?: MetricId }) =>
    `/clientes/${clientId}?aba=resultados&mes=${p.month ?? month}&meses=${p.span ?? span}&metrica=${p.metric ?? chosen}`;
  const r = await getClientResults(auth, clientId, { until: month, months: span });
  const focus = r.months.at(-1)!;
  const before = r.months.at(-2)?.numbers;

  const readings = RESULT_METRICS.flatMap((id) => {
    const reading = interpretMetric(id, focus.metrics[id].value);
    return reading ? [{ id, ...reading }] : [];
  });
  const missing = [...new Set(RESULT_METRICS.flatMap((id) => focus.metrics[id].missing))];
  const blank = RESULT_METRICS.filter((id) => focus.metrics[id].value === null);

  const hints: Partial<Record<MonthlyField, string>> = {};
  if (focus.crm.won)
    hints.newCustomers = `Em Leads: ${plural(focus.crm.won, "virou cliente", "viraram clientes")} no mês.`;
  if (focus.crm.value) hints.revenue = `Em Leads: ${brl.format(focus.crm.value)} fechados no mês.`;
  if (
    before &&
    before.activeCustomersStart !== null &&
    before.cancelledCustomers !== null &&
    before.newCustomers !== null
  )
    hints.activeCustomersStart = `O mês anterior terminou com ${before.activeCustomersStart - before.cancelledCustomers + before.newCustomers}.`;
  if (focus.adSpend?.source === "synced")
    hints.adSpend = `Lido das plataformas de anúncios: ${brl.format(focus.adSpend.amount)}. Digite o total só se houver gasto fora delas.`;

  if (focus.adSpend?.read !== undefined)
    hints.adSpend = `As plataformas informam ${brl.format(focus.adSpend.read)}, e é esse valor que sai no relatório do cliente. Apague o digitado para usar o lido.`;

  const manage = can(auth.role, "results.manage") && !archived;
  return (
    <div className="flex flex-col gap-6">
      <MonthNav
        month={month}
        previous={shiftMonth(month, -1)}
        next={month < now ? shiftMonth(month, 1) : null}
        span={span}
        href={href}
      />
      {readings.length ? (
        <ul className="flex flex-col gap-1">
          {readings.map((x) => (
            <li key={x.id} className="flex flex-wrap items-baseline gap-x-2 text-base">
              <Dot tone={LEVEL[x.level]}>
                {METRICS[x.id].sigla}{" "}
                <span className="tabular font-mono">{formatMetric(x.id, focus.metrics[x.id].value)}</span>
              </Dot>
              <span className="text-muted">{x.text}.</span>
            </li>
          ))}
        </ul>
      ) : null}
      <MetricTable
        caption="Métricas mês a mês"
        metrics={RESULT_METRICS}
        months={r.months}
        period={r.period}
        chosen={chosen}
        chooseHref={(id) => href({ metric: id })}
      />
      <section>
        <SectionTitle aside={METRICS[chosen].formula}>
          Evolução: <Termo id={chosen}>{METRICS[chosen].name}</Termo>
        </SectionTitle>
        <TrendChart
          title={METRICS[chosen].name}
          points={r.months.map((m) => ({
            label: shortMonth(m.month),
            value: m.metrics[chosen].value,
            text: formatMetric(chosen, m.metrics[chosen].value),
          }))}
          format={(v) => formatMetric(chosen, v)}
        />
      </section>
      {blank.length ? (
        <section>
          <SectionTitle
            aside={missing.length ? `${plural(missing.length, "dado por informar", "dados por informar")}` : undefined}
          >
            O que falta em {monthLabel(month).toLowerCase()}
          </SectionTitle>
          <dl className="grid gap-x-8 lg:grid-cols-2">
            {blank.map((id) => {
              const m = focus.metrics[id];
              return (
                <div key={id} className="flex items-baseline gap-3 border-b border-line py-1.5 text-base">
                  <dt className="w-24 shrink-0 font-medium text-fg">{METRICS[id].sigla}</dt>
                  <dd className="min-w-0 text-muted">
                    {m.missing.length ? m.missing.map((k) => INPUT_LABELS[k]).join(", ") : m.reason}
                  </dd>
                </div>
              );
            })}
          </dl>
        </section>
      ) : null}
      {manage ? (
        <Card id="numeros">
          <CardHeader
            title={`Números de ${monthLabel(month).toLowerCase()}`}
            description="Deixe vazio o que você não sabe: a métrica fica em branco em vez de sair errada. Leads, visitas e NPS entram sozinhos."
          />
          <ResultsForm key={month} clientId={clientId} month={month} numbers={focus.numbers} hints={hints} />
        </Card>
      ) : null}
      <p className="text-sm text-muted">
        As conversões contam os leads que entraram no mês, até onde chegaram hoje. A coluna Período soma os meses e só
        depois divide, com os meses completos.{" "}
        <Link href={`/resultados/nps?cliente=${clientId}`} className="hover:text-fg hover:underline">
          Pesquisas de NPS deste cliente
        </Link>
      </p>
    </div>
  );
}
