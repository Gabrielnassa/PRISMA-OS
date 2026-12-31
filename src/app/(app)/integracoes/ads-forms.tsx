"use client";

import { ActionForm, SubmitButton } from "@/components/form";
import { useToastAction } from "@/components/toast";
import { Field, Input } from "@/components/ui";
import { connectSystemUserAction } from "./actions";

/** Token de usuário do sistema: vai uma vez para o servidor, que guarda criptografado. */
export function SystemUserForm() {
  const [state, action] = useToastAction(connectSystemUserAction);
  return (
    <ActionForm action={action} state={state} resetOnSuccess className="flex max-w-xl flex-col gap-3">
      <Field
        label="Token do usuário do sistema"
        htmlFor="ads-token"
        error={state.status === "error" ? (state.fieldErrors?.token ?? state.message) : undefined}
        hint="Fica criptografado e não aparece de novo."
      >
        <Input id="ads-token" name="token" type="password" autoComplete="off" spellCheck={false} required />
      </Field>
      <div>
        <SubmitButton size="sm" variant="secondary" pendingText="Conferindo...">
          Conectar com o token
        </SubmitButton>
      </div>
    </ActionForm>
  );
}
