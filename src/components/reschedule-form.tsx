"use client";

import { publicationOpAction } from "@/app/(app)/publicacoes/actions";
import { ActionForm, FormMessage, SubmitButton } from "./form";
import { useToastAction } from "./toast";
import { Input } from "./ui";

/** Troca o horário sem cancelar e refazer o agendamento. `value` no horário de Brasília. */
export function RescheduleForm({ id, value, label }: { id: string; value: string; label: string }) {
  const [state, action] = useToastAction(publicationOpAction);
  return (
    <details className="text-sm">
      <summary className="cursor-pointer text-muted hover:text-fg hover:underline">Reagendar</summary>
      <ActionForm action={action} state={state} className="mt-2 flex flex-wrap items-center gap-2">
        <input type="hidden" name="publicationId" value={id} />
        <input type="hidden" name="op" value="reschedule" />
        <Input
          type="datetime-local"
          name="scheduledAt"
          aria-label={`Novo horário de ${label}`}
          defaultValue={value}
          required
          className="w-auto"
        />
        <SubmitButton size="sm" variant="secondary">
          Trocar
        </SubmitButton>
        {state.status === "error" ? <FormMessage state={state} /> : null}
      </ActionForm>
    </details>
  );
}
