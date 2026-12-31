import { cx } from "@/components/ui";
import { changeOf, formatPosition } from "@/lib/seo/opportunities";

export const NUMBER = "tabular text-right font-mono whitespace-nowrap";
export const count = (n: number) => n.toLocaleString("pt-BR");

/** Variação em relação ao período anterior. Verde quando melhora, vermelho quando piora 10% ou mais. */
export function Change({ now, before }: { now: number; before: number }) {
  const change = changeOf(now, before);
  if (change === null) return <span className="text-muted">—</span>;
  const pct = Math.round(change * 100);
  return (
    <span className={cx(pct >= 10 ? "text-ok" : pct <= -10 ? "text-danger" : "text-muted")}>
      {pct > 0 ? "+" : ""}
      {pct}%
    </span>
  );
}

/** Posição e de onde ela veio. Na busca, número menor é melhor. */
export function Position({ now, before }: { now: number | null; before: number | null }) {
  const moved = now !== null && before !== null ? now - before : 0;
  return (
    <>
      {formatPosition(now)}
      {Math.abs(moved) >= 0.5 ? (
        <span className={cx("ml-1.5 text-sm", moved < 0 ? "text-ok" : "text-danger")}>
          <span className="sr-only">{moved < 0 ? "subiu de" : "caiu de"} </span>
          <span aria-hidden>{moved < 0 ? "↑" : "↓"} </span>
          {formatPosition(before)}
        </span>
      ) : null}
    </>
  );
}
