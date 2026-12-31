import Link from "next/link";
import { cx } from "@/components/ui";
import { monthLabel } from "@/lib/content/editorial";
import { MONTH_SPANS } from "./months";

/** Mês em foco (anterior e próximo) e tamanho do período. */
export function MonthNav({
  month,
  previous,
  next,
  span,
  href,
}: {
  month: string;
  previous: string;
  /** `null` no mês atual: não há resultado futuro. */
  next: string | null;
  span: number;
  href: (p: { month?: string; span?: number }) => string;
}) {
  const link = "rounded-sm px-1.5 text-muted hover:bg-surface-2 hover:text-fg";
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 text-base">
      <nav aria-label="Mês" className="flex items-center gap-1">
        <Link href={href({ month: previous })} className={link} aria-label="Mês anterior" scroll={false}>
          ←
        </Link>
        <span className="min-w-36 text-center font-medium text-fg">{monthLabel(month)}</span>
        {next ? (
          <Link href={href({ month: next })} className={link} aria-label="Próximo mês" scroll={false}>
            →
          </Link>
        ) : null}
      </nav>
      <nav aria-label="Período" className="flex items-center gap-1">
        {MONTH_SPANS.map((n) => (
          <Link
            key={n}
            href={href({ span: n })}
            scroll={false}
            aria-current={n === span ? "true" : undefined}
            className={cx(link, n === span && "bg-surface-2 text-fg")}
          >
            {n} meses
          </Link>
        ))}
      </nav>
    </div>
  );
}
