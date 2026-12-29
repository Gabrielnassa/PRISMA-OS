"use client";

import { useActionState } from "react";
import { CopyButton } from "@/components/copy-button";
import { ActionForm, FormMessage, SubmitButton } from "@/components/form";
import { Alert, Field, Input, Select } from "@/components/ui";
import type { ActionState } from "@/server/actions";
import { createSurveyAction } from "../actions";

export function SurveyForm({ clients, clientId }: { clients: Array<{ id: string; name: string }>; clientId: string }) {
  const [state, action] = useActionState(createSurveyAction, { status: "idle" } as ActionState<{ url: string }>);
  const errors = state.status === "error" ? (state.fieldErrors ?? {}) : {};
  return (
    <ActionForm action={action} state={state} resetOnSuccess className="grid gap-4 p-4 sm:grid-cols-2 lg:grid-cols-4">
      <Field label="Cliente" htmlFor="n-client" error={errors.clientId}>
        <Select id="n-client" name="clientId" defaultValue={clientId} required>
          <option value="">Escolha</option>
          {clients.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </Select>
      </Field>
      <Field label="Nome interno" htmlFor="n-title" error={errors.title} hint="Quem responde não vê.">
        <Input id="n-title" name="title" required minLength={2} maxLength={120} placeholder="Compradores de dezembro" />
      </Field>
      <Field
        label="Tipo de link"
        htmlFor="n-kind"
        error={errors.kind}
        hint="Coletivo: uma resposta por navegador, para mandar a muita gente."
      >
        <Select id="n-kind" name="kind" defaultValue="collective">
          <option value="collective">Coletivo anônimo</option>
          <option value="single">Uma resposta só</option>
        </Select>
      </Field>
      <Field label="Validade (dias)" htmlFor="n-days" error={errors.days}>
        <Input id="n-days" name="days" type="number" min={1} max={180} defaultValue={30} required />
      </Field>
      {state.status === "error" ? (
        <div className="sm:col-span-2 lg:col-span-4">
          <FormMessage state={state} />
        </div>
      ) : null}
      {state.status === "ok" && state.data ? (
        <div className="flex flex-col gap-2 sm:col-span-2 lg:col-span-4">
          <Alert tone="success" title="Link criado">
            Copie agora: ele não aparece de novo.
          </Alert>
          <div className="flex flex-wrap items-center gap-3">
            <output className="min-w-0 rounded-sm border border-line bg-surface px-3 py-1.5 font-mono text-sm break-all text-fg">
              {state.data.url}
            </output>
            <CopyButton text={state.data.url} label="Copiar link" />
          </div>
        </div>
      ) : null}
      <div className="sm:col-span-2 lg:col-span-4">
        <SubmitButton pendingText="Criando...">Criar link</SubmitButton>
      </div>
    </ActionForm>
  );
}
