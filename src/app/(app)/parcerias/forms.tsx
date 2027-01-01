"use client";

import { useServerAction } from "@/components/server-action";
import Link from "next/link";
import { useState } from "react";
import { ActionForm, FormMessage, SubmitButton } from "@/components/form";
import { useToastAction } from "@/components/toast";
import { buttonClass, Field, fieldClass, Input, Select, Textarea } from "@/components/ui";
import { decimalField } from "@/lib/decimal";
import {
  CHANNEL_LABELS,
  CHANNELS,
  KIND_LABELS,
  PARTNER_KINDS,
  PARTNER_STAGE_LABELS,
  PARTNER_STAGES,
  type PartnerKind,
  type PartnerStage,
} from "@/lib/partners";
import type { ActionState } from "@/server/actions";
import {
  addAuthorizationAction,
  addDeliveryAction,
  createPartnerAction,
  movePartnerAction,
  updatePartnerAction,
} from "./actions";

type Option = { id: string; name: string };
export interface PartnerValues {
  kind: PartnerKind;
  name: string;
  handle: string;
  profileUrl: string;
  audience: number | null;
  topic: string;
  email: string;
  phone: string;
  fee: number | null;
  nextStep: string;
  nextStepOn: string | null;
  notes: string;
}
const BLANK: PartnerValues = {
  kind: "ugc",
  name: "",
  handle: "",
  profileUrl: "",
  audience: null,
  topic: "",
  email: "",
  phone: "",
  fee: null,
  nextStep: "",
  nextStepOn: null,
  notes: "",
};

const errorsOf = (state: ActionState) => (state.status === "error" ? (state.fieldErrors ?? {}) : {});

function Fields({ values: v, state }: { values: PartnerValues; state: ActionState }) {
  const errors = errorsOf(state);
  const [kind, setKind] = useState(v.kind);
  const press = kind === "press";
  return (
    <>
      <Field label="Tipo" htmlFor="p-kind" error={errors.kind}>
        <Select id="p-kind" name="kind" value={kind} onChange={(e) => setKind(e.target.value as PartnerKind)}>
          {PARTNER_KINDS.map((k) => (
            <option key={k} value={k}>
              {KIND_LABELS[k]}
            </option>
          ))}
        </Select>
      </Field>
      <Field label="Nome" htmlFor="p-name" error={errors.name}>
        <Input id="p-name" name="name" defaultValue={v.name} required maxLength={200} />
      </Field>
      <Field label={press ? "Veículo" : "Perfil (@)"} htmlFor="p-handle" error={errors.handle}>
        <Input id="p-handle" name="handle" defaultValue={v.handle} maxLength={200} />
      </Field>
      <Field label={press ? "Site do veículo" : "Link do perfil"} htmlFor="p-url" error={errors.profileUrl}>
        <Input id="p-url" name="profileUrl" type="url" defaultValue={v.profileUrl} placeholder="https://" />
      </Field>
      <Field label="Assunto" htmlFor="p-topic" error={errors.topic}>
        <Input id="p-topic" name="topic" defaultValue={v.topic} maxLength={200} placeholder="Saúde, beleza, economia" />
      </Field>
      <Field label={press ? "Leitores ou audiência" : "Seguidores"} htmlFor="p-audience" error={errors.audience}>
        <Input
          id="p-audience"
          name="audience"
          inputMode="numeric"
          defaultValue={v.audience ?? ""}
          className="tabular font-mono"
        />
      </Field>
      <Field label="E-mail" htmlFor="p-email" error={errors.email}>
        <Input id="p-email" name="email" type="email" defaultValue={v.email} maxLength={300} />
      </Field>
      <Field label="Telefone" htmlFor="p-phone" error={errors.phone}>
        <Input id="p-phone" name="phone" type="tel" defaultValue={v.phone} placeholder="(11) 98888-7777" />
      </Field>
      <Field label="Próximo passo" htmlFor="p-next" error={errors.nextStep}>
        <Input id="p-next" name="nextStep" defaultValue={v.nextStep} maxLength={300} placeholder="Enviar proposta" />
      </Field>
      <Field label="Data do próximo passo" htmlFor="p-next-on" error={errors.nextStepOn}>
        <Input id="p-next-on" name="nextStepOn" type="date" defaultValue={v.nextStepOn ?? ""} />
      </Field>
      <Field label="Valor combinado (R$)" htmlFor="p-fee" error={errors.fee} hint="Vazio quando não há pagamento.">
        <Input
          id="p-fee"
          name="fee"
          inputMode="decimal"
          defaultValue={decimalField(v.fee)}
          placeholder="1.500,00"
          className="tabular font-mono"
        />
      </Field>
      <Field label="Observações" htmlFor="p-notes" error={errors.notes} className="sm:col-span-2">
        <Textarea id="p-notes" name="notes" defaultValue={v.notes} maxLength={4000} />
      </Field>
    </>
  );
}

export function NewPartnerForm({ clients, clientId }: { clients: Option[]; clientId: string }) {
  const [state, action] = useServerAction(createPartnerAction);
  return (
    <ActionForm action={action} state={state} className="grid max-w-3xl gap-4 sm:grid-cols-2">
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
      <Fields values={BLANK} state={state} />
      <div className="sm:col-span-2">
        <FormMessage state={state} />
      </div>
      <div className="flex gap-2 sm:col-span-2">
        <SubmitButton>Cadastrar parceria</SubmitButton>
        <Link href="/parcerias" className={buttonClass("ghost")}>
          Cancelar
        </Link>
      </div>
    </ActionForm>
  );
}

export function EditPartnerForm({ partnerId, values }: { partnerId: string; values: PartnerValues }) {
  const [state, action] = useToastAction(updatePartnerAction);
  return (
    <ActionForm action={action} state={state} className="grid gap-4 p-4 sm:grid-cols-2">
      <input type="hidden" name="partnerId" value={partnerId} />
      <Fields values={values} state={state} />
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

/** Escolher não grava: aparece o botão Mover, para quem percorre as opções pelo teclado. */
export function PartnerStageSelect({
  partnerId,
  name,
  stage,
}: {
  partnerId: string;
  name: string;
  stage: PartnerStage;
}) {
  const [state, action] = useToastAction(movePartnerAction);
  const [pick, setPick] = useState<{ from: PartnerStage; to: PartnerStage } | null>(null);
  const to = pick?.from === stage ? pick.to : stage;
  return (
    <ActionForm action={action} state={state} className="flex flex-wrap items-center gap-1.5">
      <input type="hidden" name="partnerId" value={partnerId} />
      <select
        name="stage"
        aria-label={`Etapa de ${name}`}
        value={to}
        onChange={(e) => setPick({ from: stage, to: e.target.value as PartnerStage })}
        className={fieldClass("seta h-7 w-36 pr-7 max-md:h-11")}
      >
        {PARTNER_STAGES.map((s) => (
          <option key={s} value={s}>
            {PARTNER_STAGE_LABELS[s]}
          </option>
        ))}
      </select>
      {to !== stage ? (
        <SubmitButton variant="secondary" size="sm" pendingText="Movendo...">
          Mover
        </SubmitButton>
      ) : null}
      {state.status === "error" ? (
        <p role="alert" className="w-full text-sm text-danger">
          {state.message}
        </p>
      ) : null}
    </ActionForm>
  );
}

export function AuthorizationForm({
  partnerId,
  today,
  documents,
}: {
  partnerId: string;
  today: string;
  /** Documentos e imagens da Mídia do cliente que podem servir de prova. */
  documents: Array<{ id: string; filename: string }>;
}) {
  const [state, action] = useToastAction(addAuthorizationAction);
  const errors = errorsOf(state);
  return (
    <ActionForm action={action} state={state} resetOnSuccess className="grid gap-4 sm:grid-cols-2">
      <input type="hidden" name="partnerId" value={partnerId} />
      <Field label="O que pode ser usado" htmlFor="a-subject" error={errors.subject} className="sm:col-span-2">
        <Input
          id="a-subject"
          name="subject"
          required
          maxLength={500}
          placeholder="Vídeo do depoimento e fotos do dia"
        />
      </Field>
      <fieldset className="sm:col-span-2">
        <legend className="mb-1.5 text-base font-medium text-fg">Onde pode ser usado</legend>
        <div className="flex flex-wrap gap-x-5 gap-y-2">
          {CHANNELS.map((c) => (
            <label key={c} className="flex items-center gap-2 text-base text-fg max-md:min-h-11">
              <input type="checkbox" name="channels" value={c} className="size-4 accent-accent" />
              {CHANNEL_LABELS[c]}
            </label>
          ))}
        </div>
        {errors.channels ? (
          <p role="alert" className="mt-1 text-sm text-danger">
            {errors.channels}
          </p>
        ) : null}
      </fieldset>
      <Field label="Começa em" htmlFor="a-start" error={errors.startsOn}>
        <Input id="a-start" name="startsOn" type="date" defaultValue={today} required />
      </Field>
      <Field label="Termina em" htmlFor="a-end" error={errors.endsOn} hint="Vazio só se o documento não tem prazo.">
        <Input id="a-end" name="endsOn" type="date" />
      </Field>
      <Field
        label="Documento de prova"
        htmlFor="a-proof"
        error={errors.proofMediaId}
        hint={
          documents.length
            ? "Contrato, termo ou captura da conversa."
            : "Envie o documento em Mídia para escolher aqui."
        }
      >
        <Select id="a-proof" name="proofMediaId" defaultValue="">
          <option value="">Nenhum</option>
          {documents.map((d) => (
            <option key={d.id} value={d.id}>
              {d.filename}
            </option>
          ))}
        </Select>
      </Field>
      <Field label="Onde está a prova" htmlFor="a-note" error={errors.proofNote} hint="Obrigatório sem documento.">
        <Input id="a-note" name="proofNote" maxLength={500} placeholder="E-mail de 12/12, pasta de contratos" />
      </Field>
      {state.status === "error" ? (
        <div className="sm:col-span-2">
          <FormMessage state={state} />
        </div>
      ) : null}
      <div className="sm:col-span-2">
        <SubmitButton variant="secondary">Registrar autorização</SubmitButton>
      </div>
    </ActionForm>
  );
}

export function DeliveryForm({ partnerId, today }: { partnerId: string; today: string }) {
  const [state, action] = useToastAction(addDeliveryAction);
  const errors = errorsOf(state);
  return (
    <ActionForm action={action} state={state} resetOnSuccess className="grid gap-4 sm:grid-cols-2">
      <input type="hidden" name="partnerId" value={partnerId} />
      <Field label="O que foi entregue" htmlFor="d-title" error={errors.title} className="sm:col-span-2">
        <Input id="d-title" name="title" required maxLength={300} placeholder="Vídeo de 30 segundos, post ou matéria" />
      </Field>
      <Field label="Link" htmlFor="d-url" error={errors.url}>
        <Input id="d-url" name="url" type="url" placeholder="https://" />
      </Field>
      <Field label="Data" htmlFor="d-date" error={errors.deliveredOn}>
        <Input id="d-date" name="deliveredOn" type="date" defaultValue={today} required />
      </Field>
      {state.status === "error" ? (
        <div className="sm:col-span-2">
          <FormMessage state={state} />
        </div>
      ) : null}
      <div className="sm:col-span-2">
        <SubmitButton variant="secondary">Registrar entrega</SubmitButton>
      </div>
    </ActionForm>
  );
}
