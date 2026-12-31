import Link from "next/link";
import { Termo } from "@/components/termo";
import { cx } from "@/components/ui";
import {
  formatChange,
  formatMetric,
  METRIC_GROUP_LABELS,
  METRICS,
  type AggregateResult,
  type MetricChange,
  type MetricGroup,
  type MetricId,
  type MetricResult,
} from "@/lib/metrics";
import { shortMonth } from "./months";

type Cell = MetricResult & { change: MetricChange | null };

/** Um valor com a mudança contra o mês anterior. Em branco, o motivo fica na dica e no leitor de tela. */
export function MetricValue({ id, cell }: { id: MetricId; cell: Cell }) {
  if (cell.value === null)
    return (
      <span title={cell.reason} className="inline-flex justify-end gap-1.5 text-faint">
        <span aria-hidden>—</span>
        <span className="sr-only">Sem valor. {cell.reason}</span>
        <span aria-hidden className="w-18" />
      </span>
    );
  const c = cell.change;
  return (
    <span className="inline-flex items-baseline justify-end gap-1.5 whitespace-nowrap">
      {formatMetric(id, cell.value)}
      <span
        className={cx("w-18 text-right text-xs", c?.direction === "worse" ? "text-warn" : "text-muted")}
        title={c ? "Mudança contra o mês anterior" : undefined}
      >
        {c && c.direction !== "same" ? formatChange(id, c) : ""}
        {c?.direction === "worse" ? <span className="sr-only"> (piorou)</span> : null}
        {c?.direction === "better" ? <span className="sr-only"> (melhorou)</span> : null}
      </span>
    </span>
  );
}

const th =
  "h-8 border-b border-line px-2.5 text-xs font-medium tracking-[0.05em] whitespace-nowrap text-muted uppercase";
const td = "h-[34px] border-b border-line px-2.5 py-1.5";
const sticky = "sticky left-0 z-10 bg-bg";

/** Métricas nas linhas, meses nas colunas (o mais recente à direita). */
export function MetricTable({
  caption,
  metrics,
  months,
  period,
  chosen,
  chooseHref,
}: {
  caption: string;
  metrics: readonly MetricId[];
  months: Array<{ month: string; metrics: Partial<Record<MetricId, Cell>> }>;
  /** Coluna do período inteiro (soma e depois divide). */
  period?: Partial<Record<MetricId, AggregateResult>>;
  chosen: MetricId;
  chooseHref: (id: MetricId) => string;
}) {
  const groups = Object.keys(METRIC_GROUP_LABELS) as MetricGroup[];
  return (
    <div className="relative overflow-x-auto" role="region" aria-label={caption} tabIndex={0}>
      <table className="w-full text-left text-base">
        <caption className="sr-only">{caption}</caption>
        <thead>
          <tr>
            <th scope="col" className={cx(th, sticky)}>
              Métrica
            </th>
            {months.map((m, i) => (
              <th
                key={m.month}
                scope="col"
                className={cx(th, "text-right", i === months.length - 1 && "text-fg")}
                aria-current={i === months.length - 1 ? "date" : undefined}
              >
                {/* Alinha com o número, não com a mudança ao lado dele. */}
                <span className="inline-block pr-[78px]">{shortMonth(m.month)}</span>
              </th>
            ))}
            {period ? (
              <th scope="col" className={cx(th, "text-right")}>
                Período
              </th>
            ) : null}
            <th scope="col" className={cx(th, "text-right")}>
              <span className="sr-only">Gráfico</span>
            </th>
          </tr>
        </thead>
        {groups.map((g) => {
          const rows = metrics.filter((id) => METRICS[id].group === g);
          if (!rows.length) return null;
          return (
            <tbody key={g}>
              <tr>
                <th
                  scope="rowgroup"
                  colSpan={months.length + (period ? 3 : 2)}
                  className="h-8 border-b border-line px-2.5 pt-2 text-left text-sm font-medium text-muted"
                >
                  <span className="sticky left-2.5">{METRIC_GROUP_LABELS[g]}</span>
                </th>
              </tr>
              {rows.map((id) => {
                const p = period?.[id];
                return (
                  <tr key={id} className={id === chosen ? "bg-surface" : undefined}>
                    <th
                      scope="row"
                      className={cx(td, sticky, "font-medium whitespace-nowrap text-fg", id === chosen && "bg-surface")}
                    >
                      <Termo id={id}>{METRICS[id].sigla}</Termo>
                    </th>
                    {months.map((m) => {
                      const cell = m.metrics[id];
                      return (
                        <td key={m.month} className={cx(td, "tabular text-right font-mono text-fg")}>
                          {cell ? <MetricValue id={id} cell={cell} /> : null}
                        </td>
                      );
                    })}
                    {p ? (
                      <td className={cx(td, "tabular text-right font-mono whitespace-nowrap text-fg")}>
                        {p.value === null ? (
                          <span className="text-faint" title={p.reason}>
                            <span aria-hidden>—</span>
                            <span className="sr-only">Sem valor. {p.reason}</span>
                          </span>
                        ) : (
                          <>
                            {formatMetric(id, p.value)}
                            {p.used < p.total ? (
                              <span className="ml-1.5 text-xs text-muted" title="Meses com todos os dados">
                                {p.used}/{p.total}
                              </span>
                            ) : null}
                          </>
                        )}
                      </td>
                    ) : null}
                    <td className={cx(td, "text-right")}>
                      <Link
                        href={chooseHref(id)}
                        scroll={false}
                        aria-current={id === chosen ? "true" : undefined}
                        aria-label={`Ver a evolução de ${METRICS[id].sigla}`}
                        className={cx(
                          "text-sm whitespace-nowrap hover:text-fg hover:underline",
                          id === chosen ? "text-fg" : "text-muted",
                        )}
                      >
                        {id === chosen ? "No gráfico" : "Gráfico"}
                      </Link>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          );
        })}
      </table>
    </div>
  );
}
