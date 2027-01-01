"use client";

import { useServerAction } from "@/components/server-action";
import { Field, Input } from "@/components/ui";
import { ActionForm, FormMessage, SubmitButton } from "@/components/form";
import { setupAction } from "./actions";

export function SetupForm() {
  const [state, action] = useServerAction(setupAction);
  const errors = state.status === "error" ? state.fieldErrors : undefined;
  return (
    <ActionForm action={action} state={state} className="flex flex-col gap-4">
      <Field
        label="Código de instalação"
        htmlFor="code"
        hint="O valor de SETUP_CODE na configuração do servidor."
        error={errors?.code}
      >
        <Input id="code" name="code" type="password" autoComplete="off" required autoFocus />
      </Field>
      <Field label="Nome da agência" htmlFor="organizationName" error={errors?.organizationName}>
        <Input id="organizationName" name="organizationName" autoComplete="organization" required />
      </Field>
      <Field label="Seu nome" htmlFor="ownerName" error={errors?.ownerName}>
        <Input id="ownerName" name="ownerName" autoComplete="name" required />
      </Field>
      <Field label="Seu e-mail" htmlFor="ownerEmail" hint="Será o seu login." error={errors?.ownerEmail}>
        <Input id="ownerEmail" name="ownerEmail" type="email" autoComplete="username" required />
      </Field>
      <Field label="Senha" htmlFor="password" hint="Mínimo de 10 caracteres, com letras e números.">
        <Input id="password" name="password" type="password" autoComplete="new-password" required />
      </Field>
      <Field label="Repita a senha" htmlFor="passwordAgain" error={errors?.passwordAgain}>
        <Input id="passwordAgain" name="passwordAgain" type="password" autoComplete="new-password" required />
      </Field>
      <FormMessage state={state} />
      <SubmitButton pendingText="Criando..." className="mt-1 w-full">
        Criar agência e entrar
      </SubmitButton>
    </ActionForm>
  );
}
