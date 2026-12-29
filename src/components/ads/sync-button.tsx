"use client";

import { ActionForm, SubmitButton } from "@/components/form";
import { useToastAction } from "@/components/toast";
import { syncAdsAction } from "@/app/(app)/campanhas/actions";

/** "Atualizar agora" de uma conta; a espera entre pedidos é conferida no servidor. */
export function SyncButton({ accountId }: { accountId: string }) {
  const [state, action] = useToastAction(syncAdsAction);
  return (
    <ActionForm action={action} state={state} className="flex flex-wrap items-center gap-2">
      <input type="hidden" name="accountId" value={accountId} />
      {state.status === "error" ? (
        <span role="alert" className="text-sm text-danger">
          {state.message}
        </span>
      ) : null}
      <SubmitButton size="sm" variant="secondary" pendingText="Pedindo...">
        Atualizar agora
      </SubmitButton>
    </ActionForm>
  );
}
