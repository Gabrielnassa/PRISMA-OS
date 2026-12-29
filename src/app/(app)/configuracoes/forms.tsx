"use client";

import { useActionState } from "react";
import { Field, Input, Textarea } from "@/components/ui";
import { ActionForm, FormMessage, SubmitButton } from "@/components/form";
import { emailAction, orgSettingsAction, passwordAction } from "./actions";

export function OrgSettingsForm({
  org,
  canEdit,
}: {
  org: { name: string; globalContext: string; requireDistinctApprover: boolean };
  canEdit: boolean;
}) {
  const [state, action] = useActionState(orgSettingsAction, { status: "idle" });
  return (
    <ActionForm action={action} state={state} className="grid gap-4 p-5">
      <fieldset disabled={!canEdit} className="grid gap-4">
        <Field label="Nome da agência" htmlFor="o-name">
          <Input id="o-name" name="name" defaultValue={org.name} required minLength={2} maxLength={120} />
        </Field>
        <Field
          label="Contexto global da agência"
          htmlFor="o-context"
          hint="Regras que valem para todos os clientes (ex.: linguagem inclusiva, cuidados com temas de saúde)."
        >
          <Textarea
            id="o-context"
            name="globalContext"
            defaultValue={org.globalContext}
            maxLength={20000}
            className="min-h-40"
          />
        </Field>
        <label className="flex items-start gap-3 text-base">
          <input
            type="checkbox"
            name="requireDistinctApprover"
            defaultChecked={org.requireDistinctApprover}
            className="mt-0.5 accent-accent"
          />
          <span>
            <span className="font-medium text-fg">Exigir aprovador diferente de quem solicitou</span>
            <span className="block text-muted">Impede que a mesma pessoa envie e aprove a própria peça.</span>
          </span>
        </label>
      </fieldset>
      <FormMessage state={state} />
      {canEdit ? (
        <div>
          <SubmitButton>Salvar configurações</SubmitButton>
        </div>
      ) : null}
    </ActionForm>
  );
}

export function PasswordForm({ redirectTo, stacked = false }: { redirectTo?: string; stacked?: boolean }) {
  const [state, action] = useActionState(passwordAction, { status: "idle" });
  return (
    <ActionForm
      action={action}
      state={state}
      resetOnSuccess
      className={stacked ? "grid gap-4 p-5" : "grid gap-4 p-5 md:grid-cols-3"}
    >
      {redirectTo ? <input type="hidden" name="redirectTo" value={redirectTo} /> : null}
      <Field label="Senha atual" htmlFor="pw-current">
        <Input id="pw-current" name="current" type="password" autoComplete="current-password" required />
      </Field>
      <Field label="Nova senha" htmlFor="pw-next" hint="Mínimo 10 caracteres, com letras e números.">
        <Input id="pw-next" name="next" type="password" autoComplete="new-password" required minLength={10} />
      </Field>
      <Field label="Confirmar nova senha" htmlFor="pw-confirm">
        <Input id="pw-confirm" name="confirm" type="password" autoComplete="new-password" required minLength={10} />
      </Field>
      <div className={stacked ? "" : "md:col-span-3"}>
        <FormMessage state={state} />
      </div>
      <div>
        <SubmitButton variant={stacked ? "primary" : "secondary"} className={stacked ? "h-10 w-full" : undefined}>
          {stacked ? "Salvar e continuar" : "Alterar senha"}
        </SubmitButton>
      </div>
    </ActionForm>
  );
}

export function EmailForm() {
  const [state, action] = useActionState(emailAction, { status: "idle" });
  return (
    <ActionForm action={action} state={state} resetOnSuccess className="grid gap-4 p-5 md:grid-cols-2">
      <Field label="Novo e-mail de login" htmlFor="em-new">
        <Input id="em-new" name="email" type="email" autoComplete="email" required maxLength={200} />
      </Field>
      <Field label="Sua senha" htmlFor="em-password" hint="Para confirmar que é você.">
        <Input id="em-password" name="password" type="password" autoComplete="current-password" required />
      </Field>
      <div className="md:col-span-2">
        <FormMessage state={state} />
      </div>
      <div>
        <SubmitButton variant="secondary">Trocar login</SubmitButton>
      </div>
    </ActionForm>
  );
}
