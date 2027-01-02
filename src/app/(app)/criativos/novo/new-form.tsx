"use client";

import { useState } from "react";
import { ActionForm, FormMessage, SubmitButton } from "@/components/form";
import { useToastAction } from "@/components/toast";
import { Alert, Field, Input, Select, Textarea } from "@/components/ui";
import { TEXT_FOLD, TEXT_LIMITS } from "@/lib/creatives";
import { createCreativesAction, writeCreativeAction } from "../actions";

interface FormProps {
  clients: Array<{ id: string; name: string }>;
  campaigns: Array<{ id: string; clientId: string; name: string }>;
  clientId: string;
  campaignId: string;
  ready: boolean;
}

function ClientAndCampaign({
  clients,
  campaigns,
  clientId,
  campaignId,
  setClientId,
  setCampaignId,
  hint,
  emptyHint,
}: Omit<FormProps, "ready"> & {
  setClientId: (id: string) => void;
  setCampaignId: (id: string) => void;
  hint?: string;
  emptyHint?: string;
}) {
  const own = campaigns.filter((c) => c.clientId === clientId);
  return (
    <>
      <Field label="Cliente" htmlFor="clientId">
        <Select
          id="clientId"
          name="clientId"
          required
          value={clientId}
          onChange={(e) => {
            setClientId(e.target.value);
            setCampaignId("");
          }}
        >
          <option value="">Escolha o cliente</option>
          {clients.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </Select>
      </Field>
      <Field label="Campanha" htmlFor="campaignId" hint={clientId && !own.length ? emptyHint : hint}>
        <Select
          id="campaignId"
          name="campaignId"
          value={campaignId}
          disabled={!own.length}
          onChange={(e) => setCampaignId(e.target.value)}
        >
          <option value="">Sem campanha</option>
          {own.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </Select>
      </Field>
    </>
  );
}

export function NewCreativesForm({
  clients,
  campaigns,
  clientId: initialClient,
  campaignId: initialCampaign,
  ready,
}: FormProps) {
  const [state, action] = useToastAction(createCreativesAction);
  const [clientId, setClientId] = useState(initialClient);
  const [campaignId, setCampaignId] = useState(initialCampaign);
  return (
    <ActionForm action={action} state={state} className="flex max-w-2xl flex-col gap-5">
      <ClientAndCampaign
        {...{ clients, campaigns, clientId, campaignId, setClientId, setCampaignId }}
        hint="A IA lê os números, os sinais e os anúncios no ar para propor ideias diferentes das atuais."
        emptyHint="Este cliente não tem campanhas lidas. Descreva o anúncio no pedido."
      />
      <Field
        label={campaignId ? "Pedido (opcional)" : "Pedido"}
        htmlFor="request"
        hint="O que vender, para quem e a oferta, com preços e prazos corretos."
      >
        <Textarea id="request" name="request" rows={5} maxLength={2000} required={!campaignId} />
      </Field>
      <Field label="Quantidade" htmlFor="count" className="max-w-48">
        <Select id="count" name="count" defaultValue="3">
          {[1, 2, 3, 4, 5].map((n) => (
            <option key={n} value={n}>
              {n === 1 ? "1 variação" : `${n} variações`}
            </option>
          ))}
        </Select>
      </Field>
      {ready ? null : (
        <Alert tone="warning">
          Nenhuma IA conectada. A administração conecta em Integrações. Sem IA, use Escrever à mão.
        </Alert>
      )}
      <FormMessage state={state} />
      <div>
        <SubmitButton disabled={!ready} pendingText="Escrevendo, até um minuto...">
          Escrever variações
        </SubmitButton>
      </div>
    </ActionForm>
  );
}

/** O mesmo criativo, com o texto de quem escreve. */
export function WriteCreativeForm({
  clients,
  campaigns,
  clientId: initialClient,
  campaignId: initialCampaign,
}: FormProps) {
  const [state, action] = useToastAction(writeCreativeAction);
  const [clientId, setClientId] = useState(initialClient);
  const [campaignId, setCampaignId] = useState(initialCampaign);
  const upTo = (n: number) => `Até ${n} caracteres, para não cortar.`;
  return (
    <ActionForm action={action} state={state} className="flex max-w-2xl flex-col gap-5">
      <ClientAndCampaign {...{ clients, campaigns, clientId, campaignId, setClientId, setCampaignId }} />
      <Field label="Nome do criativo" htmlFor="angle" hint="Só a equipe vê. Ajuda a achar depois.">
        <Input id="angle" name="angle" required maxLength={200} />
      </Field>
      <Field
        label="Texto principal"
        htmlFor="primaryText"
        hint={`O começo decide: depois de uns ${TEXT_FOLD} caracteres, o resto fica atrás do "ver mais".`}
      >
        <Textarea id="primaryText" name="primaryText" rows={6} required maxLength={3000} />
      </Field>
      <Field label="Título" htmlFor="headline" hint={upTo(TEXT_LIMITS.headline)}>
        <Input id="headline" name="headline" required maxLength={255} />
      </Field>
      <Field label="Descrição (opcional)" htmlFor="description" hint={upTo(TEXT_LIMITS.description)}>
        <Input id="description" name="description" maxLength={255} />
      </Field>
      <Field label="O que a imagem mostra" htmlFor="visual" hint="Você escolhe a imagem na próxima tela.">
        <Textarea id="visual" name="visual" rows={3} required maxLength={3000} />
      </Field>
      <FormMessage state={state} />
      <div>
        <SubmitButton pendingText="Salvando...">Salvar e escolher a imagem</SubmitButton>
      </div>
    </ActionForm>
  );
}
