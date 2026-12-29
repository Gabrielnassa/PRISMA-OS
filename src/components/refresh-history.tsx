"use client";

import { refreshHistoryAction } from "@/app/(app)/publicacoes/agendar/actions";
import { ActionForm, SubmitButton } from "./form";
import { useToastAction } from "./toast";

export function RefreshHistory({ clientId }: { clientId: string }) {
  const [state, action] = useToastAction(refreshHistoryAction);
  return (
    <ActionForm action={action} state={state}>
      <input type="hidden" name="clientId" value={clientId} />
      <SubmitButton variant="secondary" size="sm" pendingText="Lendo o perfil...">
        Atualizar
      </SubmitButton>
    </ActionForm>
  );
}
