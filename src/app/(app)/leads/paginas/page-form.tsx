"use client";

import { useActionState, useState } from "react";
import { ActionForm, FormMessage, SubmitButton } from "@/components/form";
import { useToastAction } from "@/components/toast";
import { Field, Input, LinkButton, Select, Textarea } from "@/components/ui";
import type { ActionState } from "@/server/actions";
import type { IntakeUrls } from "@/server/services/landing-pages";
import { createPageAction, rotateTokenAction, updatePageAction } from "../actions";
import { Instructions } from "./instructions";

interface PageValues {
  name: string;
  url: string;
  goal: string;
  ctaText: string;
  consentText: string;
}

function PageFields({ values: v, state }: { values: PageValues; state: ActionState<unknown> }) {
  const errors = state.status === "error" ? (state.fieldErrors ?? {}) : {};
  return (
    <>
      <Field label="Nome" htmlFor="p-name" error={errors.name}>
        <Input id="p-name" name="name" defaultValue={v.name} required maxLength={120} placeholder="Oferta de verão" />
      </Field>
      <Field
        label="Endereço da página"
        htmlFor="p-url"
        error={errors.url}
        hint="Só formulários deste domínio podem enviar pelo navegador."
      >
        <Input
          id="p-url"
          name="url"
          type="url"
          defaultValue={v.url}
          required
          maxLength={2000}
          placeholder="https://site.com.br/oferta"
        />
      </Field>
      <Field label="Objetivo" htmlFor="p-goal" error={errors.goal}>
        <Input id="p-goal" name="goal" defaultValue={v.goal} maxLength={200} placeholder="Pedido de orçamento" />
      </Field>
      <Field
        label="Texto do botão (CTA)"
        htmlFor="p-cta"
        error={errors.ctaText}
        hint="Trocar o texto começa uma contagem nova, para comparar com o anterior."
      >
        <Input id="p-cta" name="ctaText" defaultValue={v.ctaText} maxLength={120} placeholder="Quero um orçamento" />
      </Field>
      <Field
        label="Texto de autorização"
        htmlFor="p-consent"
        error={errors.consentText}
        hint="A frase que a pessoa aceita no formulário. Fica guardada com o lead."
        className="sm:col-span-2"
      >
        <Textarea
          id="p-consent"
          name="consentText"
          defaultValue={v.consentText}
          maxLength={1000}
          placeholder="Aceito receber contato da empresa sobre este pedido."
        />
      </Field>
    </>
  );
}

export function NewPageForm({ clients, clientId }: { clients: Array<{ id: string; name: string }>; clientId: string }) {
  const [state, action] = useActionState(createPageAction, { status: "idle" } as ActionState<
    IntakeUrls & { id: string }
  >);
  // Textos do envio, para já saírem no exemplo de formulário.
  const [sent, setSent] = useState({ ctaText: "", consentText: "" });
  if (state.status === "ok" && state.data)
    return (
      <div className="flex max-w-3xl flex-col gap-5">
        <Instructions urls={state.data} {...sent} />
        <div>
          <LinkButton href={`/leads/paginas/${state.data.id}`}>Ir para a página</LinkButton>
        </div>
      </div>
    );
  return (
    <ActionForm
      action={(form) => {
        setSent({ ctaText: String(form.get("ctaText") ?? ""), consentText: String(form.get("consentText") ?? "") });
        action(form);
      }}
      state={state}
      className="grid max-w-3xl gap-4 sm:grid-cols-2"
    >
      <Field label="Cliente" htmlFor="p-client" className="sm:col-span-2">
        <Select id="p-client" name="clientId" defaultValue={clientId} required>
          <option value="">Escolha</option>
          {clients.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </Select>
      </Field>
      <PageFields values={{ name: "", url: "", goal: "", ctaText: "", consentText: "" }} state={state} />
      <div className="sm:col-span-2">
        <FormMessage state={state} />
      </div>
      <div className="sm:col-span-2">
        <SubmitButton pendingText="Criando...">Criar página</SubmitButton>
      </div>
    </ActionForm>
  );
}

export function EditPageForm({ pageId, values, active }: { pageId: string; values: PageValues; active: boolean }) {
  const [state, action] = useToastAction(updatePageAction);
  return (
    <ActionForm action={action} state={state} className="grid gap-4 p-4 sm:grid-cols-2">
      <input type="hidden" name="pageId" value={pageId} />
      <PageFields values={values} state={state} />
      <Field label="Recebimento" htmlFor="p-active">
        <Select id="p-active" name="active" defaultValue={String(active)}>
          <option value="true">Recebendo</option>
          <option value="false">Pausado</option>
        </Select>
      </Field>
      {state.status === "error" ? (
        <div className="sm:col-span-2">
          <FormMessage state={state} />
        </div>
      ) : null}
      <div className="sm:col-span-2">
        <SubmitButton>Salvar</SubmitButton>
      </div>
    </ActionForm>
  );
}

/** Gera um endereço novo e mostra as instruções uma única vez. */
export function RotateToken({
  pageId,
  ctaText,
  consentText,
}: {
  pageId: string;
  ctaText: string;
  consentText: string;
}) {
  const [state, action] = useToastAction(rotateTokenAction);
  return (
    <div className="flex flex-col gap-4 p-4">
      {state.status === "ok" && state.data ? (
        <Instructions urls={state.data} ctaText={ctaText} consentText={consentText} />
      ) : (
        <p className="text-base text-muted">
          O endereço aparece só quando é criado. Se você o perdeu ou ele vazou, gere outro e troque no site.
        </p>
      )}
      <ActionForm
        action={action}
        state={state}
        confirmMessage="Gerar outro endereço? O atual para de receber na hora, até você trocar no site."
        confirmLabel="Gerar outro"
      >
        <input type="hidden" name="pageId" value={pageId} />
        <SubmitButton variant="secondary" pendingText="Gerando...">
          Gerar outro endereço
        </SubmitButton>
      </ActionForm>
      {state.status === "error" ? <FormMessage state={state} /> : null}
    </div>
  );
}
