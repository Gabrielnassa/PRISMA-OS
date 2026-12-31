"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import type { ActionState } from "@/server/actions";
import type { ContentSortKey } from "@/server/services/content";
import type { ContentStatus } from "@/lib/content/status";
import type { Sort } from "@/lib/sort";
import { FORMAT_LABELS, type ContentFormat } from "@/lib/content/document";
import { StatusBadge } from "./status";
import { BulkBar, SelectableItem, SelectableRow, SelectAll, SelectBox, Selection } from "./selection";
import { SortTh, Table, Td, Th, cx } from "./ui";

export interface ContentRow {
  id: string;
  title: string;
  clientName: string;
  format: ContentFormat;
  status: ContentStatus;
  currentVersion: number | null;
  hasApprovedVersion: boolean;
  assigneeName: string | null;
  /** Dia e mês do prazo. */
  dueLabel: string | null;
  overdue: boolean;
  /** Já formatado no servidor (evita diferença de fuso/ICU na hidratação). */
  updatedLabel: string;
  /** Data e hora completas (dica ao passar o mouse). */
  updatedTitle: string;
}

/**
 * Tabela de conteúdos. Com `bulk`, ganha seleção e ações em lote (responsável,
 * prazo e exclusão, conforme o papel). Com `sort`, os cabeçalhos ordenam.
 */
export function ContentTable({
  items,
  showClient = true,
  bulk,
  sort,
  sortHrefs,
  footer,
}: {
  items: ContentRow[];
  showClient?: boolean;
  bulk?: {
    members: Array<{ id: string; name: string }>;
    onApply?: (ids: string[], op: string, extra: string) => Promise<ActionState>;
    onDelete?: (ids: string[]) => Promise<ActionState<{ deleted: string[] }>>;
  };
  sort?: Sort<ContentSortKey>;
  sortHrefs?: Record<ContentSortKey, string>;
  footer?: ReactNode;
}) {
  const selecting = Boolean(bulk?.onApply || bulk?.onDelete);
  const th = (key: ContentSortKey, label: string) =>
    sort && sortHrefs ? (
      <SortTh column={key} sort={sort} href={(k) => sortHrefs[k]}>
        {label}
      </SortTh>
    ) : (
      <Th scope="col">{label}</Th>
    );
  const due = (c: ContentRow) =>
    c.dueLabel ? (
      <span className={cx("tabular", c.overdue ? "text-warn" : "text-muted")}>
        {c.dueLabel}
        {c.overdue ? <span className="sr-only"> (atrasado)</span> : null}
      </span>
    ) : (
      <span className="text-muted">—</span>
    );

  return (
    <Selection ids={items.filter((i) => i.status !== "generating").map((i) => i.id)}>
      {bulk && selecting ? (
        <BulkBar
          noun={["conteúdo", "conteúdos"]}
          onApply={bulk.onApply}
          onDelete={bulk.onDelete}
          deleteNote="Versões, aprovações e comentários também serão apagados."
          groups={[
            {
              label: "Passar para",
              options: [
                ...bulk.members.map((m) => ({ value: `resp:${m.id}`, label: m.name })),
                { value: "resp:none", label: "Ninguém" },
              ],
            },
            {
              label: "Prazo",
              options: [
                { value: "prazo", label: "Definir prazo", ask: { type: "date", label: "Novo prazo" } },
                { value: "prazo:none", label: "Tirar o prazo" },
              ],
            },
          ]}
        />
      ) : null}
      {/* Celular: cartões em vez de tabela com rolagem lateral. */}
      <ul className="divide-y divide-line md:hidden">
        {items.map((c) => (
          <SelectableItem key={c.id} id={c.id}>
            {selecting ? <SelectBox id={c.id} label={`Selecionar ${c.title} (lista)`} className="mt-1" /> : null}
            <div className="min-w-0 flex-1">
              <Link href={`/conteudos/${c.id}`} className="block leading-snug font-medium text-fg">
                {c.title}
              </Link>
              <div className="mt-1 text-sm text-muted">
                {[
                  showClient ? c.clientName : null,
                  FORMAT_LABELS[c.format],
                  c.currentVersion ? `v${c.currentVersion}` : null,
                  c.assigneeName,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </div>
              <div className="mt-2 flex items-center justify-between gap-3">
                <StatusBadge status={c.status} />
                <span className="text-sm text-muted" title={c.updatedTitle}>
                  {c.updatedLabel}
                </span>
              </div>
            </div>
          </SelectableItem>
        ))}
      </ul>
      <div className="hidden md:block">
        <Table>
          <thead>
            <tr>
              {selecting ? (
                <Th className="w-9 pr-0">
                  <SelectAll />
                </Th>
              ) : null}
              {th("titulo", "Título")}
              {showClient ? th("cliente", "Cliente") : null}
              {th("formato", "Formato")}
              {th("status", "Status")}
              <Th scope="col">Versão</Th>
              <Th scope="col">Responsável</Th>
              {th("prazo", "Prazo")}
              {th("atualizado", "Atualizado")}
            </tr>
          </thead>
          <tbody>
            {items.map((c) => (
              <SelectableRow key={c.id} id={c.id}>
                {selecting ? (
                  <Td className="w-9 pr-0">
                    <SelectBox
                      id={c.id}
                      label={`Selecionar ${c.title}`}
                      title="Em geração: aguarde terminar para selecionar"
                    />
                  </Td>
                ) : null}
                <Td>
                  <Link href={`/conteudos/${c.id}`} className="font-medium text-fg underline-offset-4 hover:underline">
                    {c.title}
                  </Link>
                </Td>
                {showClient ? <Td>{c.clientName}</Td> : null}
                <Td className="whitespace-nowrap">{FORMAT_LABELS[c.format]}</Td>
                <Td className="whitespace-nowrap">
                  <StatusBadge status={c.status} />
                </Td>
                <Td className="whitespace-nowrap">
                  {c.currentVersion ? `v${c.currentVersion}` : "—"}
                  {c.hasApprovedVersion ? <span className="ml-1 text-sm text-ok">(aprovada)</span> : null}
                </Td>
                <Td className="whitespace-nowrap">{c.assigneeName ?? <span className="text-muted">Ninguém</span>}</Td>
                <Td className="whitespace-nowrap">{due(c)}</Td>
                <Td className="text-base whitespace-nowrap text-muted">
                  <span title={c.updatedTitle}>{c.updatedLabel}</span>
                </Td>
              </SelectableRow>
            ))}
          </tbody>
        </Table>
      </div>
      {footer}
    </Selection>
  );
}
