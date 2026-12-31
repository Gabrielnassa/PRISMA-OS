"use client";

import { useState } from "react";
import { ActionForm, FormMessage, SubmitButton } from "@/components/form";
import { useToastAction } from "@/components/toast";
import { Alert, Field, Select, Textarea } from "@/components/ui";
import { createCreativesAction } from "../actions";

export function NewCreativesForm({
  clients,
  campaigns,
  clientId: initialClient,
  campaignId: initialCampaign,
  ready,
}: {
  clients: Array<{ id: string; name: string }>;
  campaigns: Array<{ id: string; clientId: string; name: string }>;
  clientId: string;
  campaignId: string;
  ready: boolean;
}) {
  const [state, action] = useToastAction(createCreativesAction);
  const [clientId, setClientId] = useState(initialClient);
  const [campaignId, setCampaignId] = useState(initialCampaign);
  const own = campaigns.filter((c) => c.clientId === clientId);
  return (
    <ActionForm action={action} state={state} className="flex max-w-2xl flex-col gap-5">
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
      <Field
        label="Campanha de partida"
        htmlFor="campaignId"
        hint={
          clientId && !own.length
            ? "Este cliente não tem campanhas lidas da Meta. Descreva o anúncio no pedido."
            : "A IA lê os números, os sinais e os anúncios no ar para propor ideias diferentes das atuais."
        }
      >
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
          Nenhuma IA conectada. A administração conecta em Integrações, com a chave de uma IA.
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
