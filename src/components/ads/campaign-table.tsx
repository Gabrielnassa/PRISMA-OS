import Link from "next/link";
import type { ReactNode } from "react";
import { COLUMNS, CPL_HELP, type ColumnId } from "@/lib/ads/columns";
import { formatChange, formatCount, formatDecimal, formatMoney, formatPercent, formatRoas } from "@/lib/ads/format";
import { PLATFORM_INFO } from "@/lib/ads/platforms";
import { costLabel, RESULT_LABELS } from "@/lib/ads/results";
import type { CampaignRow } from "@/server/services/ads-campaigns";
import { Table, Td, Th, cx, formatDateTime, formatRelative } from "../ui";
import { Term } from "./term";
import { VerdictDot } from "./verdict-dot";

export type SortKey = "campanha" | "cliente" | "veredito" | ColumnId;
export interface Sort {
  key: SortKey;
  dir: "asc" | "desc";
}

const NUMBER = "tabular text-right font-mono whitespace-nowrap";

/** "CPL" se todas buscam lead, "CPA" se nenhuma busca, os dois nomes se a lista mistura. */
function costHeader(rows: CampaignRow[]): { label: string; help: string | null } {
  const labels = new Set(rows.map((r) => costLabel(r.resultType)));
  if (labels.size === 2)
    return { label: "CPL ou CPA", help: `${CPL_HELP} Nas outras campanhas, CPA: custo por resultado.` };
  if (labels.has("CPL")) return { label: "CPL", help: CPL_HELP };
  return { label: "CPA", help: "Custo por resultado: gasto dividido pelos resultados." };
}

function goalText(r: CampaignRow): string {
  if (!r.goal) return "—";
  if (r.resultType === "purchase" && r.goal.targetRoas !== null) return formatRoas(r.goal.targetRoas);
  return formatMoney(r.goal.targetCostPerResult, r.currency);
}

function cell(id: Exclude<ColumnId, "resultados" | "atualizado">, r: CampaignRow): string {
  switch (id) {
    case "gasto":
      return formatMoney(r.totals.spend, r.currency);
    case "cpa":
      return formatMoney(r.totals.cpa, r.currency);
    case "meta":
      return goalText(r);
    case "tendencia":
      return formatChange(r.trendPct);
    case "roas":
      return formatRoas(r.totals.conversionValue > 0 ? r.totals.roas : null);
    case "ctr":
      return formatPercent(r.totals.ctr, 2);
    case "cpc":
      return formatMoney(r.totals.cpc, r.currency);
    case "cpm":
      return formatMoney(r.totals.cpm, r.currency);
    case "frequencia":
      return formatDecimal(r.frequency, 2);
    case "alcance":
      return formatCount(r.reach);
  }
}

/**
 * Tabela de campanhas, uma linha por campanha. Sem `sort`/`sortHref`, os
 * cabeçalhos não ordenam (ex.: aba do cliente).
 */
export function CampaignTable({
  rows,
  columns,
  showClient = true,
  sort,
  sortHref,
}: {
  rows: CampaignRow[];
  columns: ColumnId[];
  showClient?: boolean;
  sort?: Sort;
  sortHref?: (key: SortKey) => string;
}) {
  const cost = costHeader(rows);
  const mixed = new Set(rows.map((r) => r.platform)).size > 1;
  const head = (
    key: SortKey,
    label: string,
    help: string | null,
    props: { right?: boolean; colSpan?: number } = {},
  ) => {
    const on = sort?.key === key;
    const id = `sigla-${key}`;
    const arrow = on ? <span aria-hidden>{sort.dir === "asc" ? "↑" : "↓"}</span> : null;
    const text: ReactNode = sortHref ? (
      <Link
        href={sortHref(key)}
        aria-describedby={help ? id : undefined}
        className={cx("inline-flex items-center gap-1 hover:text-fg", on && "text-fg")}
      >
        {label}
        {arrow}
      </Link>
    ) : (
      label
    );
    return (
      <Th
        key={key}
        scope="col"
        colSpan={props.colSpan}
        aria-sort={on ? (sort.dir === "asc" ? "ascending" : "descending") : undefined}
        className={props.right ? "text-right" : undefined}
      >
        {help ? (
          <Term id={id} help={help} focusable={!sortHref}>
            {text}
          </Term>
        ) : (
          text
        )}
      </Th>
    );
  };
  return (
    <>
      {/* Celular: uma lista com o essencial, sem rolagem lateral. */}
      <ul className="divide-y divide-line border-y border-line md:hidden">
        {rows.map((r) => (
          <li key={r.id} className="py-3">
            <Link href={`/campanhas/${r.id}`} className="block font-medium text-fg">
              {r.name}
            </Link>
            {showClient || mixed ? (
              <div className="text-sm text-muted">
                {[showClient ? r.clientName : null, mixed ? PLATFORM_INFO[r.platform].name : null]
                  .filter(Boolean)
                  .join(" · ")}
              </div>
            ) : null}
            <div className="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1">
              <VerdictDot verdict={r.verdict} />
              <span className="tabular font-mono text-fg">{formatMoney(r.totals.spend, r.currency)}</span>
              <span className="text-muted">
                {costLabel(r.resultType)}{" "}
                <span className="tabular font-mono text-fg">{formatMoney(r.totals.cpa, r.currency)}</span>
              </span>
            </div>
          </li>
        ))}
      </ul>
      <div className="hidden md:block">
        <Table>
          <thead>
            <tr>
              {head("veredito", "Veredito", null)}
              {head("campanha", "Campanha", null)}
              {showClient ? head("cliente", "Cliente", null) : null}
              {COLUMNS.filter((c) => columns.includes(c.id)).map((c) =>
                c.id === "resultados"
                  ? head(c.id, c.label, c.help, { colSpan: 2 })
                  : c.id === "cpa"
                    ? head(c.id, cost.label, cost.help, { right: true })
                    : head(c.id, c.label, c.help, { right: true }),
              )}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id} className="transition-colors hover:bg-surface">
                <Td className="whitespace-nowrap">
                  <VerdictDot verdict={r.verdict} title={r.summary} />
                </Td>
                <Td className="min-w-56">
                  <Link href={`/campanhas/${r.id}`} className="font-medium text-fg underline-offset-4 hover:underline">
                    {r.name}
                  </Link>
                  {mixed ? <div className="text-sm text-muted">{PLATFORM_INFO[r.platform].name}</div> : null}
                </Td>
                {showClient ? <Td className="whitespace-nowrap">{r.clientName}</Td> : null}
                {COLUMNS.filter((c) => columns.includes(c.id)).flatMap((c) => {
                  if (c.id === "resultados")
                    return [
                      <Td key="n" className={cx(NUMBER, "w-px pr-1.5")}>
                        {formatCount(r.totals.results)}
                      </Td>,
                      <Td key="tipo" className="pl-0 text-sm whitespace-nowrap text-muted">
                        {RESULT_LABELS[r.resultType][r.totals.results === 1 ? "one" : "many"]}
                      </Td>,
                    ];
                  if (c.id === "atualizado")
                    return (
                      <Td key={c.id} className="text-right whitespace-nowrap text-muted">
                        <span title={formatDateTime(r.lastSyncedAt)}>{formatRelative(r.lastSyncedAt)}</span>
                      </Td>
                    );
                  return (
                    <Td key={c.id} className={NUMBER}>
                      {cell(c.id, r)}
                    </Td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </Table>
      </div>
    </>
  );
}
