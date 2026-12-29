"use client";

import { useEffect, useRef } from "react";
import { ActionForm, SubmitButton } from "@/components/form";
import { useToastAction } from "@/components/toast";
import { buttonClass, cx } from "@/components/ui";
import { COLUMNS, type ColumnId } from "@/lib/ads/columns";
import { saveColumnsAction } from "./actions";

/** Escolha das colunas da tabela. Abre e fecha sem JavaScript (details); Esc e clique fora também fecham. */
export function ColumnPicker({ selected }: { selected: ColumnId[] }) {
  const ref = useRef<HTMLDetailsElement>(null);
  const [state, action] = useToastAction(saveColumnsAction);
  useEffect(() => {
    if (state.status === "ok") ref.current?.removeAttribute("open");
  }, [state]);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || !el.open) return;
      el.open = false;
      el.querySelector("summary")?.focus();
    };
    const onClick = (e: MouseEvent) => {
      if (el.open && !el.contains(e.target as Node)) el.open = false;
    };
    el.addEventListener("keydown", onKey);
    document.addEventListener("click", onClick);
    return () => {
      el.removeEventListener("keydown", onKey);
      document.removeEventListener("click", onClick);
    };
  }, []);
  return (
    <details ref={ref} className="relative max-md:hidden">
      <summary className={cx(buttonClass("secondary"), "cursor-pointer list-none [&::-webkit-details-marker]:hidden")}>
        Colunas
      </summary>
      <div className="absolute right-0 z-20 mt-1 w-60 rounded-md border border-line bg-surface p-3 shadow-[0_4px_16px_rgb(0_0_0/0.35)]">
        <ActionForm action={action} state={state} key={selected.join(".")}>
          <fieldset>
            <legend className="mb-2 text-sm text-muted">Colunas visíveis</legend>
            <div className="flex flex-col gap-1.5">
              {COLUMNS.map((c) => (
                <label key={c.id} className="flex items-center gap-2 text-base text-fg">
                  <input type="checkbox" name="coluna" value={c.id} defaultChecked={selected.includes(c.id)} />
                  {c.id === "cpa" ? "CPA e CPL" : c.label}
                </label>
              ))}
            </div>
          </fieldset>
          <div className="mt-3 flex items-center justify-between gap-1">
            <SubmitButton size="sm">Aplicar</SubmitButton>
            <SubmitButton size="sm" variant="ghost" name="op" value="padrao">
              Usar o padrão
            </SubmitButton>
          </div>
        </ActionForm>
      </div>
    </details>
  );
}
