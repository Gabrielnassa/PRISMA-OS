"use client";

import { callAction } from "@/components/server-action";
import { useState, useTransition, type ReactNode } from "react";
import { ActionForm, FormMessage, SubmitButton } from "@/components/form";
import { useToast, useToastAction } from "@/components/toast";
import { Input, cx } from "@/components/ui";
import { moveEntryAction } from "./actions";

const TYPE = "application/x-prisma-calendario";
type Move = { kind: string; ids: string; from: string };

/** Entrada que muda de dia: arrastando no computador ou pelo botão, que serve ao teclado e ao celular. */
export function MovableEntry({
  move,
  title,
  min,
  max,
  children,
}: {
  move: Move;
  title: string;
  min?: string;
  max?: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [state, action] = useToastAction(moveEntryAction);
  return (
    <div
      draggable
      onDragStart={(e) => {
        e.dataTransfer.setData(TYPE, JSON.stringify(move));
        e.dataTransfer.effectAllowed = "move";
      }}
      className="group/move relative cursor-grab active:cursor-grabbing"
    >
      {children}
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className={cx(
          "ml-4 rounded-sm px-1 text-sm text-muted hover:text-fg hover:underline",
          "md:absolute md:top-1 md:right-1 md:ml-0 md:bg-surface-2 md:opacity-0 md:group-hover/move:opacity-100 md:focus-visible:opacity-100",
        )}
      >
        Mudar dia<span className="sr-only"> de {title}</span>
      </button>
      {open ? (
        <ActionForm action={action} state={state} className="flex flex-wrap items-center gap-1.5 px-1.5 py-1">
          <input type="hidden" name="kind" value={move.kind} />
          <input type="hidden" name="ids" value={move.ids} />
          <Input
            type="date"
            name="day"
            aria-label={`Novo dia de ${title}`}
            defaultValue={move.from}
            min={min}
            max={max}
            required
            className="w-full max-w-40"
          />
          <SubmitButton size="sm" variant="secondary">
            Mudar
          </SubmitButton>
          {state.status === "error" ? <FormMessage state={state} /> : null}
        </ActionForm>
      ) : null}
    </div>
  );
}

/** Dia do mês que recebe o que for solto nele. */
export function DropDay({ day, className, children }: { day: string; className?: string; children: ReactNode }) {
  const toast = useToast();
  const [over, setOver] = useState(false);
  const [pending, start] = useTransition();
  const accepts = (e: React.DragEvent) => e.dataTransfer.types.includes(TYPE);
  return (
    <div
      data-day={day}
      aria-busy={pending}
      onDragOver={(e) => {
        if (!accepts(e)) return;
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false);
      }}
      onDrop={(e) => {
        setOver(false);
        if (!accepts(e)) return;
        e.preventDefault();
        const move = JSON.parse(e.dataTransfer.getData(TYPE)) as Move;
        if (move.from === day) return;
        const form = new FormData();
        form.set("kind", move.kind);
        form.set("ids", move.ids);
        form.set("day", day);
        start(async () => {
          const r = await callAction(() => moveEntryAction({ status: "idle" }, form));
          if (r.status !== "idle" && r.message) toast(r.status === "ok" ? "success" : "error", r.message);
        });
      }}
      className={cx(className, over && "ring-2 ring-accent ring-inset", pending && "opacity-60")}
    >
      {children}
    </div>
  );
}
