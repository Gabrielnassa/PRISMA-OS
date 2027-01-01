"use client";

import { useServerAction } from "@/components/server-action";
import { useState } from "react";
import { ActionForm, FormMessage, SubmitButton } from "@/components/form";
import { Button, Field, Input, Textarea } from "@/components/ui";
import { decideProposalAction } from "./actions";

export function ProposalDecision({ token }: { token: string }) {
  const [state, action] = useServerAction(decideProposalAction);
  const [declining, setDeclining] = useState(false);
  const errors = state.status === "error" ? state.fieldErrors : undefined;
  return (
    <ActionForm action={action} state={state} className="flex max-w-md flex-col gap-4">
      <input type="hidden" name="token" value={token} />
      <input type="hidden" name="decision" value={declining ? "decline" : "accept"} />
      <Field label="Seu nome completo" htmlFor="pr-name" error={errors?.name}>
        <Input id="pr-name" name="name" required minLength={3} maxLength={160} autoComplete="name" />
      </Field>
      {declining ? (
        <Field label="O que pesou na decisão (opcional)" htmlFor="pr-note" error={errors?.note}>
          <Textarea id="pr-note" name="note" maxLength={2000} className="min-h-20" />
        </Field>
      ) : (
        <>
          <Field label="CPF ou CNPJ" htmlFor="pr-doc" error={errors?.document}>
            <Input id="pr-doc" name="document" required maxLength={20} autoComplete="off" />
          </Field>
          <div>
            <label className="flex items-start gap-2 text-base text-fg">
              <input type="checkbox" name="agree" required className="mt-1" />
              Li a proposta e o contrato acima e concordo.
            </label>
            {errors?.agree ? <p className="mt-1 text-sm text-danger">{errors.agree}</p> : null}
          </div>
        </>
      )}
      {state.status === "error" && !errors ? <FormMessage state={state} /> : null}
      <div className="flex flex-wrap gap-2">
        <SubmitButton pendingText="Enviando...">{declining ? "Recusar a proposta" : "Aceitar a proposta"}</SubmitButton>
        <Button type="button" variant="ghost" onClick={() => setDeclining((v) => !v)}>
          {declining ? "Voltar" : "Não vou aceitar"}
        </Button>
      </div>
    </ActionForm>
  );
}
