import Link from "next/link";
import type { ReactNode } from "react";
import type { Sort } from "@/lib/sort";
import { cx } from "./cx";
import { Th } from "./table";

/** Cabeçalho que ordena a tabela. A seta aparece só na coluna em uso. */
export function SortTh<K extends string>({
  column,
  sort,
  href,
  className,
  children,
}: {
  column: K;
  sort: Sort<K>;
  href: (column: K) => string;
  className?: string;
  children: ReactNode;
}) {
  const on = sort.key === column;
  return (
    <Th
      scope="col"
      aria-sort={on ? (sort.dir === "asc" ? "ascending" : "descending") : undefined}
      className={className}
    >
      <Link
        href={href(column)}
        scroll={false}
        className={cx("inline-flex items-center gap-1 hover:text-fg", on && "text-fg")}
      >
        {children}
        {on ? <span aria-hidden>{sort.dir === "asc" ? "↑" : "↓"}</span> : null}
      </Link>
    </Th>
  );
}
