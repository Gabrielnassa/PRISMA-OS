"use client";

import { useServerAction } from "@/components/server-action";
import Link from "next/link";

import { ActionForm, FormMessage, SubmitButton } from "@/components/form";
import { useToastAction } from "@/components/toast";
import { buttonClass, Field, Input, Select, Textarea } from "@/components/ui";
import { decimalField } from "@/lib/decimal";
import { LEAD_SOURCES, SOURCE_LABELS, type LeadSource } from "@/lib/leads/sources";
import { LEAD_STAGES, STAGE_LABELS } from "@/lib/leads/stages";
import type { ActionState } from "@/server/actions";
import { createLeadAction, updateLeadAction } from "./actions";

type Option = { id: string; name: string };
interface Values {
  name: string;
  email: string;
  phone: string;
  source: LeadSource;
  campaign: string;
  value: number | null;
  ownerId: string | null;
  notes: string;
}

const BLANK: Values = {
  name: "",
  email: "",
  phone: "",
  source: "other",
  campaign: "",
  value: null,
  ownerId: null,
  notes: "",
};

function Fields({ values: v, owners, state }: { values: Values; owners: Option[]; state: ActionState }) {
  const errors = state.status === "error" ? (state.fieldErrors ?? {}) : {};
  return (
    <>
      <Field label="Nome" htmlFor="l-name" error={errors.name} className="sm:col-span-2">
        <Input id="l-name" name="name" defaultValue={v.name} required maxLength={200} />
      </Field>
      <Field label="E-mail" htmlFor="l-email" error={errors.email}>
        <Input id="l-email" name="email" type="email" defaultValue={v.email} maxLength={300} />
      </Field>
      <Field label="Telefone" htmlFor="l-phone" error={errors.phone}>
        <Input id="l-phone" name="phone" type="tel" defaultValue={v.phone} placeholder="(11) 98888-7777" />
      </Field>
      <Field label="Origem" htmlFor="l-source" error={errors.source} hint="Anúncio entra na conta do CPL.">
        <Select id="l-source" name="source" defaultValue={v.source}>
          {LEAD_SOURCES.map((s) => (
            <option key={s} value={s}>
              {SOURCE_LABELS[s]}
            </option>
          ))}
        </Select>
      </Field>
      <Field label="Campanha" htmlFor="l-campaign" error={errors.campaign}>
        <Input id="l-campaign" name="campaign" defaultValue={v.campaign} maxLength={200} />
      </Field>
      <Field label="Valor (R$)" htmlFor="l-value" error={errors.value} hint="Venda estimada ou fechada.">
        <Input
          id="l-value"
          name="value"
          inputMode="decimal"
          defaultValue={decimalField(v.value)}
          placeholder="1.500,00"
          className="tabular font-mono"
        />
      </Field>
      <Field label="Responsável" htmlFor="l-owner" error={errors.ownerId}>
        <Select id="l-owner" name="ownerId" defaultValue={v.ownerId ?? ""}>
          <option value="">Ninguém</option>
          {owners.map((o) => (
            <option key={o.id} value={o.id}>
              {o.name}
            </option>
          ))}
        </Select>
      </Field>
      <Field
        label="Observações"
        htmlFor="l-notes"
        error={errors.notes}
        hint="Só o necessário para o atendimento. Não anote dados de saúde, religião ou outros sensíveis."
        className="sm:col-span-2"
      >
        <Textarea id="l-notes" name="notes" defaultValue={v.notes} maxLength={4000} />
      </Field>
    </>
  );
}

export function EditLeadForm({ leadId, values, owners }: { leadId: string; values: Values; owners: Option[] }) {
  const [state, action] = useToastAction(updateLeadAction);
  return (
    <ActionForm action={action} state={state} className="grid gap-4 p-4 sm:grid-cols-2">
      <input type="hidden" name="leadId" value={leadId} />
      <Fields values={values} owners={owners} state={state} />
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

export function NewLeadForm({ clients, clientId, me }: { clients: Option[]; clientId: string; me: Option }) {
  const [state, action] = useServerAction(createLeadAction);
  const errors = state.status === "error" ? (state.fieldErrors ?? {}) : {};
  return (
    <ActionForm action={action} state={state} className="grid max-w-3xl gap-4 sm:grid-cols-2">
      <Field label="Cliente" htmlFor="l-client" error={errors.clientId}>
        <Select id="l-client" name="clientId" defaultValue={clientId} required>
          <option value="">Escolha</option>
          {clients.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </Select>
      </Field>
      <Field label="Etapa" htmlFor="l-stage" error={errors.stage}>
        <Select id="l-stage" name="stage" defaultValue="lead">
          {LEAD_STAGES.filter((s) => s !== "perdido").map((s) => (
            <option key={s} value={s}>
              {STAGE_LABELS[s]}
            </option>
          ))}
        </Select>
      </Field>
      <Fields values={BLANK} owners={[me]} state={state} />
      <Field
        label="Autorização de contato"
        htmlFor="l-consent"
        error={errors.consentText}
        hint="Como a pessoa autorizou. Ex.: pediu orçamento pelo WhatsApp."
        className="sm:col-span-2"
      >
        <Input id="l-consent" name="consentText" maxLength={1000} />
      </Field>
      <div className="sm:col-span-2">
        <FormMessage state={state} />
      </div>
      <div className="flex gap-2 sm:col-span-2">
        <SubmitButton>Cadastrar lead</SubmitButton>
        <Link href="/leads" className={buttonClass("ghost")}>
          Cancelar
        </Link>
      </div>
    </ActionForm>
  );
}
