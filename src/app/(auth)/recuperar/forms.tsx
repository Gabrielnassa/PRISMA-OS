"use client";

import { useActionState } from "react";
import { ActionForm, FormMessage, SubmitButton } from "@/components/form";
import { Field, Input } from "@/components/ui";
import { finishResetAction, requestResetAction, serverCodeAction } from "./actions";

export function RequestResetForm() {
  const [state, action] = useActionState(requestResetAction, { status: "idle" });
  return (
    <ActionForm action={action} state={state} className="flex flex-col gap-5">
      <Field label="E-mail do login" htmlFor="email">
        <Input id="email" name="email" type="email" autoComplete="username" required autoFocus />
      </Field>
      <FormMessage state={state} />
      <SubmitButton pendingText="Enviando..." className="h-10 w-full">
        Enviar link
      </SubmitButton>
    </ActionForm>
  );
}

function NewPassword({ errors }: { errors?: Record<string, string> }) {
  return (
    <>
      <Field
        label="Senha nova"
        htmlFor="password"
        hint="Mínimo de 10 caracteres, com letras e números."
        error={errors?.password}
      >
        <Input id="password" name="password" type="password" autoComplete="new-password" required />
      </Field>
      <Field label="Repita a senha" htmlFor="passwordAgain" error={errors?.passwordAgain}>
        <Input id="passwordAgain" name="passwordAgain" type="password" autoComplete="new-password" required />
      </Field>
    </>
  );
}

export function FinishResetForm({ token }: { token: string }) {
  const [state, action] = useActionState(finishResetAction, { status: "idle" });
  return (
    <ActionForm action={action} state={state} className="flex flex-col gap-5">
      <input type="hidden" name="token" value={token} />
      <NewPassword errors={state.status === "error" ? state.fieldErrors : undefined} />
      <FormMessage state={state} />
      <SubmitButton pendingText="Salvando..." className="h-10 w-full">
        Salvar senha
      </SubmitButton>
    </ActionForm>
  );
}

export function ServerCodeForm() {
  const [state, action] = useActionState(serverCodeAction, { status: "idle" });
  const errors = state.status === "error" ? state.fieldErrors : undefined;
  return (
    <ActionForm action={action} state={state} className="flex flex-col gap-5">
      <Field
        label="Código do servidor"
        htmlFor="code"
        hint="O valor de RECOVERY_CODE na configuração do servidor."
        error={errors?.code}
      >
        <Input id="code" name="code" type="password" autoComplete="off" required autoFocus />
      </Field>
      <Field label="E-mail do login" htmlFor="email" error={errors?.email}>
        <Input id="email" name="email" type="email" autoComplete="username" required />
      </Field>
      <NewPassword errors={errors} />
      <label className="flex items-start gap-2 text-base text-fg">
        <input type="checkbox" name="clearTwoFactor" className="mt-1 accent-accent" />
        Desligar também as duas etapas (perdi o celular)
      </label>
      <FormMessage state={state} />
      <SubmitButton pendingText="Salvando..." className="h-10 w-full">
        Salvar senha
      </SubmitButton>
    </ActionForm>
  );
}
