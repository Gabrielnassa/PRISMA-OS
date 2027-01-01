"use client";

import { callAction } from "@/components/server-action";
import { createContext, use, useState, useTransition, type ReactNode } from "react";
import type { ActionState } from "@/server/actions";
import { Button, cx, fieldClass } from "./ui";
import { useToast } from "./toast";

/**
 * Seleção de linhas e ação em lote. `Selection` envolve a tabela (que pode ser
 * montada no servidor); `SelectBox` e `SelectAll` vão nas linhas e no
 * cabeçalho; `BulkBar` aparece quando há algo selecionado.
 */
interface SelectionState {
  /** Só o que ainda está na lista: some ao excluir ou mudar de página. */
  chosen: string[];
  selectable: string[];
  toggle: (id: string) => void;
  toggleAll: () => void;
  clear: () => void;
}

const SelectionContext = createContext<SelectionState | null>(null);

function useSelection(): SelectionState {
  const s = use(SelectionContext);
  if (!s) throw new Error("Falta <Selection> em volta da tabela.");
  return s;
}

export function Selection({ ids, children }: { ids: string[]; children: ReactNode }) {
  const [selected, setSelected] = useState<string[]>([]);
  const chosen = selected.filter((id) => ids.includes(id));
  const all = ids.length > 0 && chosen.length === ids.length;
  return (
    <SelectionContext
      value={{
        chosen,
        selectable: ids,
        toggle: (id) => setSelected((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id])),
        toggleAll: () => setSelected(all ? [] : ids),
        clear: () => setSelected([]),
      }}
    >
      {children}
    </SelectionContext>
  );
}

const checkbox =
  "size-4 cursor-pointer align-middle accent-accent disabled:cursor-not-allowed disabled:opacity-40 max-md:size-5";

export function SelectBox({
  id,
  label,
  title,
  className,
}: {
  id: string;
  label: string;
  title?: string;
  className?: string;
}) {
  const { chosen, selectable, toggle } = useSelection();
  const blocked = !selectable.includes(id);
  return (
    <input
      type="checkbox"
      className={cx(checkbox, className)}
      aria-label={label}
      title={blocked ? title : undefined}
      checked={chosen.includes(id)}
      disabled={blocked}
      onChange={() => toggle(id)}
    />
  );
}

export function SelectAll() {
  const { chosen, selectable, toggleAll } = useSelection();
  return (
    <input
      type="checkbox"
      className={checkbox}
      aria-label="Selecionar todos desta página"
      ref={(el) => {
        if (el) el.indeterminate = chosen.length > 0 && chosen.length < selectable.length;
      }}
      checked={selectable.length > 0 && chosen.length === selectable.length}
      disabled={selectable.length === 0}
      onChange={toggleAll}
    />
  );
}

/** Linha de tabela que marca a seleção com o fundo. */
export function SelectableRow({ id, children }: { id: string; children: ReactNode }) {
  const on = useSelection().chosen.includes(id);
  return (
    <tr className={cx("transition-colors hover:bg-surface", on && "bg-surface-2 hover:bg-surface-2")}>{children}</tr>
  );
}

/** O mesmo, para a lista do celular. */
export function SelectableItem({ id, children }: { id: string; children: ReactNode }) {
  const on = useSelection().chosen.includes(id);
  return <li className={cx("flex gap-3 px-4 py-3.5", on && "bg-surface-2")}>{children}</li>;
}

export interface BulkOption {
  value: string;
  label: string;
  /** Pede um dado antes de aplicar. */
  ask?: { type: "text" | "date"; label: string };
}

export function BulkBar({
  noun,
  groups,
  onApply,
  onDelete,
  deleteNote,
}: {
  /** Ex.: ["lead", "leads"]. */
  noun: [string, string];
  groups: Array<{ label: string; options: BulkOption[] }>;
  onApply?: (ids: string[], op: string, extra: string) => Promise<ActionState>;
  onDelete?: (ids: string[]) => Promise<ActionState<unknown>>;
  /** O que se perde ao excluir, dito antes de confirmar. */
  deleteNote?: string;
}) {
  const { chosen, clear } = useSelection();
  const [op, setOp] = useState("");
  const [extra, setExtra] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [pending, start] = useTransition();
  const toast = useToast();
  if (chosen.length === 0) return null;

  const count = `${chosen.length} ${chosen.length === 1 ? noun[0] : noun[1]}`;
  const ask = groups.flatMap((g) => g.options).find((o) => o.value === op)?.ask;
  const run = (fn: () => Promise<ActionState<unknown>>) =>
    start(async () => {
      const r = await callAction(fn);
      if (r.status === "error") {
        toast("error", r.message);
        setConfirming(false);
        return;
      }
      if (r.status === "ok" && r.message) toast("success", r.message);
      setOp("");
      setExtra("");
      setConfirming(false);
      clear();
    });

  return (
    <div
      className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-line bg-surface px-2.5 py-2 text-base"
      role="region"
      aria-label="Ações para os selecionados"
    >
      {confirming && onDelete ? (
        <>
          <span className="text-fg">
            Excluir {count} de vez? {deleteNote} Não dá para desfazer.
          </span>
          <span className="ml-auto flex gap-2">
            <Button type="button" size="sm" variant="ghost" disabled={pending} onClick={() => setConfirming(false)}>
              Cancelar
            </Button>
            <Button
              type="button"
              size="sm"
              variant="danger"
              disabled={pending}
              aria-busy={pending}
              onClick={() => run(() => onDelete(chosen))}
            >
              {pending ? "Excluindo..." : "Sim, excluir"}
            </Button>
          </span>
        </>
      ) : (
        <>
          <span className="tabular font-medium text-fg" role="status">
            {chosen.length === 1 ? "1 selecionado" : `${chosen.length} selecionados`}
          </span>
          <button type="button" className="text-muted hover:text-fg" onClick={clear}>
            Limpar seleção
          </button>
          {onApply && groups.length ? (
            <form
              className="flex flex-wrap items-center gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                if (op) run(() => onApply(chosen, op, extra));
              }}
            >
              <select
                aria-label="O que fazer com os selecionados"
                value={op}
                onChange={(e) => {
                  setOp(e.target.value);
                  setExtra("");
                }}
                className={fieldClass("seta h-7 w-52 pr-7 max-md:h-11")}
              >
                <option value="">Escolher ação</option>
                {groups.map((g) => (
                  <optgroup key={g.label} label={g.label}>
                    {g.options.map((o) => (
                      <option key={o.value} value={o.value}>
                        {o.label}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </select>
              {ask ? (
                <input
                  type={ask.type}
                  required
                  minLength={ask.type === "text" ? 2 : undefined}
                  maxLength={ask.type === "text" ? 300 : undefined}
                  aria-label={ask.label}
                  placeholder={ask.label}
                  value={extra}
                  onChange={(e) => setExtra(e.target.value)}
                  className={fieldClass("h-7 w-44 max-md:h-11")}
                />
              ) : null}
              <Button type="submit" size="sm" variant="secondary" disabled={!op || pending} aria-busy={pending}>
                {pending ? "Aplicando..." : "Aplicar"}
              </Button>
            </form>
          ) : null}
          {onDelete ? (
            <Button type="button" size="sm" variant="danger" className="ml-auto" onClick={() => setConfirming(true)}>
              Excluir definitivamente
            </Button>
          ) : null}
        </>
      )}
    </div>
  );
}
