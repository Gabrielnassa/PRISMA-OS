"use client";

import Link from "next/link";
import { useState } from "react";
import { ActionForm, FormMessage, SubmitButton } from "@/components/form";
import { useToastAction } from "@/components/toast";
import { Input, Table, Td, Th } from "@/components/ui";
import { FORMAT_LABELS, type ContentFormat } from "@/lib/content/document";
import { toLocalInput } from "@/lib/best-time";
import { schedulePlanAction } from "./actions";

export interface PlanRow {
  contentId: string;
  title: string;
  format: ContentFormat;
  accounts: string[];
  blocked: string | null;
  at: string | null;
  reason: string | null;
}

/** Conferência antes de agendar: a pessoa tira, troca o horário e confirma. */
export function PlanForm({ clientId, rows }: { clientId: string; rows: PlanRow[] }) {
  const [state, action] = useToastAction(schedulePlanAction);
  const ready = rows.filter((r) => !r.blocked);
  const [selected, setSelected] = useState<string[]>(ready.filter((r) => r.at).map((r) => r.contentId));
  const count = ready.filter((r) => selected.includes(r.contentId)).length;
  const toggle = (id: string, on: boolean) => setSelected((s) => (on ? [...s, id] : s.filter((x) => x !== id)));
  return (
    <ActionForm
      action={action}
      state={state}
      confirmMessage={`Agendar ${count === 1 ? "1 peça" : `${count} peças`}? Cada uma sai sozinha no horário marcado. Dá para cancelar até lá.`}
      confirmLabel="Agendar"
    >
      <input type="hidden" name="clientId" value={clientId} />
      <Table>
        <thead>
          <tr>
            <Th className="w-8">
              <input
                type="checkbox"
                aria-label="Marcar todas"
                checked={count > 0 && count === ready.length}
                disabled={!ready.length}
                onChange={(e) => setSelected(e.target.checked ? ready.map((r) => r.contentId) : [])}
              />
            </Th>
            <Th>Peça</Th>
            <Th>Onde</Th>
            <Th>Quando</Th>
            <Th>Motivo</Th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const on = selected.includes(r.contentId) && !r.blocked;
            return (
              <tr key={r.contentId}>
                <Td>
                  <input
                    type="checkbox"
                    name="piece"
                    value={r.contentId}
                    aria-label={`Agendar ${r.title}`}
                    checked={on}
                    disabled={Boolean(r.blocked)}
                    onChange={(e) => toggle(r.contentId, e.target.checked)}
                  />
                </Td>
                <Td className="max-w-72">
                  <Link href={`/conteudos/${r.contentId}`} className="block truncate font-medium hover:underline">
                    {r.title}
                  </Link>
                  <span className="text-sm text-muted">{FORMAT_LABELS[r.format]}</span>
                </Td>
                <Td className="text-sm text-muted">
                  {r.accounts.map((a) => (
                    <span key={a} className="block whitespace-nowrap">
                      {a}
                    </span>
                  ))}
                </Td>
                <Td>
                  {r.blocked ? null : (
                    <Input
                      type="datetime-local"
                      name={`when-${r.contentId}`}
                      aria-label={`Data e hora de ${r.title} (Brasília)`}
                      defaultValue={r.at ? toLocalInput(r.at) : ""}
                      required={on}
                      className="w-auto"
                    />
                  )}
                </Td>
                <Td className="min-w-52 text-sm text-muted">
                  {r.blocked ? <span className="text-warn">{r.blocked}</span> : r.reason}
                </Td>
              </tr>
            );
          })}
        </tbody>
      </Table>
      <div className="flex flex-wrap items-center gap-3 px-4 py-3">
        <SubmitButton disabled={count === 0} pendingText="Agendando...">
          {count === 1 ? "Agendar 1 peça" : `Agendar ${count} peças`}
        </SubmitButton>
        <FormMessage state={state.status === "error" ? state : { status: "idle" }} />
      </div>
    </ActionForm>
  );
}
