"use client";

import { useServerAction } from "@/components/server-action";
import { useRef, useState } from "react";
import { CopyButton } from "@/components/copy-button";
import { ActionForm, FormMessage, SubmitButton } from "@/components/form";
import { useToastAction } from "@/components/toast";
import { Button, Field, Input, Select, Textarea } from "@/components/ui";
import type { ProposalContent } from "@/lib/proposal";
import { saveProposalAction, sendProposalAction } from "./actions";

type Line = { key: number; description: string; amount: string; monthly: boolean };

const moneyText = (v: number) => v.toLocaleString("pt-BR", { minimumFractionDigits: 2 });

export function ProposalForm({
  id,
  clients,
  clientId,
  clientName,
  validUntil,
  content,
}: {
  id: string | null;
  clients: Array<{ id: string; name: string }>;
  clientId: string | null;
  clientName: string;
  validUntil: string;
  content: ProposalContent;
}) {
  const [state, action] = useToastAction(saveProposalAction);
  const errors = state.status === "error" ? state.fieldErrors : undefined;
  const name = useRef<HTMLInputElement>(null);
  const [lines, setLines] = useState<Line[]>(
    content.items.length
      ? content.items.map((i, key) => ({ ...i, key, amount: moneyText(i.amount) }))
      : [{ key: 0, description: "", amount: "", monthly: true }],
  );
  const nextKey = useRef(lines.length);
  return (
    <ActionForm action={action} state={state} className="flex max-w-4xl flex-col gap-6">
      {id ? <input type="hidden" name="id" value={id} /> : null}
      <div className="grid gap-4 sm:grid-cols-3">
        <Field label="Cliente" htmlFor="pp-cliente" error={errors?.clientId}>
          <Select
            id="pp-cliente"
            name="clientId"
            defaultValue={clientId ?? ""}
            onChange={(e) => {
              const picked = clients.find((c) => c.id === e.target.value);
              if (picked && name.current) name.current.value = picked.name;
            }}
          >
            <option value="">Ainda não é cliente</option>
            {clients.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Nome na proposta" htmlFor="pp-nome" error={errors?.clientName}>
          <Input id="pp-nome" name="clientName" defaultValue={clientName} maxLength={160} required ref={name} />
        </Field>
        <Field label="Vale até" htmlFor="pp-validade" error={errors?.validUntil}>
          <Input id="pp-validade" name="validUntil" type="date" defaultValue={validUntil} required />
        </Field>
      </div>
      <Field label="Apresentação" htmlFor="pp-intro" error={errors?.intro}>
        <Textarea
          id="pp-intro"
          name="intro"
          defaultValue={content.intro}
          maxLength={3000}
          className="min-h-24"
          placeholder="O que o cliente quer resolver e como a agência vai ajudar"
        />
      </Field>

      <fieldset>
        <legend className="text-base font-medium text-fg">Itens e valores</legend>
        <ul className="mt-2 flex flex-col gap-2">
          {lines.map((l, i) => (
            <li key={l.key} className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_140px_150px_auto]">
              <Input
                name="itemDescription"
                defaultValue={l.description}
                maxLength={300}
                aria-label={`Item ${i + 1}: o que é`}
                placeholder="12 posts por mês no Instagram"
              />
              <Input
                name="itemAmount"
                defaultValue={l.amount}
                inputMode="decimal"
                aria-label={`Item ${i + 1}: valor em reais`}
                placeholder="1.500,00"
              />
              <Select
                name="itemKind"
                defaultValue={l.monthly ? "mensal" : "unico"}
                aria-label={`Item ${i + 1}: cobrança`}
              >
                <option value="mensal">Todo mês</option>
                <option value="unico">Uma vez</option>
              </Select>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={lines.length === 1}
                onClick={() => setLines((v) => v.filter((x) => x.key !== l.key))}
                aria-label={`Remover item ${i + 1}`}
              >
                Remover
              </Button>
            </li>
          ))}
        </ul>
        {errors?.items ? <p className="mt-1 text-sm text-danger">{errors.items}</p> : null}
        <div className="mt-2">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={lines.length >= 30}
            onClick={() =>
              setLines((v) => [...v, { key: nextKey.current++, description: "", amount: "", monthly: true }])
            }
          >
            Incluir item
          </Button>
        </div>
      </fieldset>

      <div className="grid gap-4 sm:grid-cols-3">
        <Field label="Começo" htmlFor="pp-comeco" error={errors?.startsOn}>
          <Input id="pp-comeco" name="startsOn" type="date" defaultValue={content.startsOn} required />
        </Field>
        <Field label="Duração em meses" htmlFor="pp-meses" hint="Vazio: sem prazo" error={errors?.months}>
          <Input id="pp-meses" name="months" type="number" min={1} max={60} defaultValue={content.months ?? ""} />
        </Field>
        <Field label="Dia do vencimento" htmlFor="pp-dia" error={errors?.dueDay}>
          <Input id="pp-dia" name="dueDay" type="number" min={1} max={31} defaultValue={content.dueDay} required />
        </Field>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field
          label="Dados da agência"
          htmlFor="pp-agencia"
          hint="Razão social, CNPJ e endereço. Fica salvo para a próxima."
          error={errors?.agency}
        >
          <Textarea id="pp-agencia" name="agency" defaultValue={content.agency} maxLength={1000} className="min-h-24" />
        </Field>
        <Field
          label="Dados do cliente"
          htmlFor="pp-dados"
          hint="Razão social ou nome, CNPJ ou CPF e endereço."
          error={errors?.client}
        >
          <Textarea id="pp-dados" name="client" defaultValue={content.client} maxLength={1000} className="min-h-24" />
        </Field>
      </div>
      <Field
        label="Contrato"
        htmlFor="pp-termos"
        hint="O texto inicial é um modelo. Peça a um advogado para revisar antes do primeiro uso; o que você mudar vale para as próximas."
        error={errors?.terms}
      >
        <Textarea
          id="pp-termos"
          name="terms"
          defaultValue={content.terms}
          maxLength={30000}
          className="min-h-96 leading-relaxed"
        />
      </Field>
      {state.status === "error" && !errors ? <FormMessage state={state} /> : null}
      <div>
        <SubmitButton pendingText="Salvando...">{id ? "Salvar" : "Criar proposta"}</SubmitButton>
      </div>
    </ActionForm>
  );
}

/** Gera o link do cliente e mostra para copiar ou mandar pelo WhatsApp. */
export function SendProposal({ id, clientName, again }: { id: string; clientName: string; again: boolean }) {
  const [state, action] = useServerAction(sendProposalAction);
  const url = state.status === "ok" ? state.data?.url : undefined;
  if (url)
    return (
      <div className="flex max-w-3xl flex-col gap-2">
        <p className="text-base break-all text-fg">{url}</p>
        <div className="flex flex-wrap items-center gap-2">
          <CopyButton text={url} label="Copiar link" />
          <a
            href={`https://wa.me/?text=${encodeURIComponent(`Olá! Segue a proposta para ${clientName}: ${url}`)}`}
            target="_blank"
            rel="noreferrer"
            className="inline-flex h-8 items-center rounded-sm border border-ok/40 px-3.5 text-base font-medium text-fg hover:bg-ok/10"
          >
            WhatsApp
          </a>
        </div>
        <p className="text-sm text-muted">Copie agora: por segurança, o link não aparece de novo.</p>
      </div>
    );
  return (
    <ActionForm action={action} state={state} className="flex flex-wrap items-center gap-3">
      <input type="hidden" name="id" value={id} />
      <SubmitButton variant={again ? "secondary" : "primary"} pendingText="Gerando...">
        {again ? "Gerar outro link" : "Gerar link para o cliente"}
      </SubmitButton>
      {state.status === "error" ? <FormMessage state={state} /> : null}
    </ActionForm>
  );
}
