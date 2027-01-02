"use client";

import { useServerAction } from "@/components/server-action";
import { useState } from "react";
import { AI_IDS, AI_INFO, aiModelLabel, type AiId } from "@/lib/ai-catalog";
import { ActionForm, FormMessage, SubmitButton } from "@/components/form";
import { Field, Input, Select, Td } from "@/components/ui";
import { useToastAction } from "@/components/toast";
import { saveAiKeyAction, saveAiRouteAction, testAiKeyAction } from "./actions";

/** Chave e modelo padrão de uma IA. A chave salva nunca volta para a tela. */
export function AiKeyForm({
  id,
  keyHint,
  model,
  serverModel,
}: {
  id: AiId;
  keyHint: string | null;
  /** Modelo padrão salvo; vazio = o do sistema. */
  model: string;
  serverModel: string;
}) {
  const [state, action] = useToastAction(saveAiKeyAction);
  const err = (k: string) => (state.status === "error" ? state.fieldErrors?.[k] : undefined);
  return (
    <ActionForm action={action} state={state} resetOnSuccess className="flex flex-col gap-3">
      <input type="hidden" name="ai" value={id} />
      <Field
        label={`Chave da API do ${AI_INFO[id].name}`}
        htmlFor={`${id}-key`}
        error={err("key")}
        hint={keyHint ? `Salva: ${keyHint}. Deixe vazio para manter.` : undefined}
      >
        <Input
          id={`${id}-key`}
          name="key"
          type="password"
          autoComplete="new-password"
          spellCheck={false}
          required={!keyHint}
        />
      </Field>
      <Field label="Modelo padrão" htmlFor={`${id}-model`} error={err("model")}>
        {/* A chave refaz o campo quando o valor salvo muda. */}
        <Select key={model} id={`${id}-model`} name="model" defaultValue={model}>
          <option value="">Padrão do sistema ({aiModelLabel(serverModel)})</option>
          {AI_INFO[id].models.map((m) => (
            <option key={m.id} value={m.id}>
              {m.label}, {m.note}
            </option>
          ))}
        </Select>
      </Field>
      <div className="flex flex-wrap items-center gap-3">
        <SubmitButton size="sm" variant="secondary">
          Salvar
        </SubmitButton>
        {state.status === "error" && !state.fieldErrors ? (
          <span role="alert" className="text-sm text-danger">
            {state.message}
          </span>
        ) : null}
      </div>
    </ActionForm>
  );
}

export function AiTestForm({ id }: { id: AiId }) {
  const [state, action] = useServerAction(testAiKeyAction);
  return (
    <ActionForm action={action} state={state} className="flex flex-col items-start gap-2">
      <input type="hidden" name="ai" value={id} />
      <SubmitButton size="sm" variant="secondary" pendingText="Testando..." aria-label={`Testar o ${AI_INFO[id].name}`}>
        Testar
      </SubmitButton>
      <FormMessage state={state} />
    </ActionForm>
  );
}

const valueOf = (ref: { id: AiId; model: string | null }) => `${ref.id}:${ref.model ?? ""}`;

/** Linha da tabela "Qual IA faz o quê". Os campos se ligam ao formulário pelo atributo `form`. */
export function AiRouteRow({
  task,
  name,
  primary,
  fallback,
  connected,
  models,
  auto,
  warning,
}: {
  task: string;
  name: string;
  primary: { id: AiId; model: string | null } | null;
  fallback: { id: AiId; model: string | null } | null;
  /** Modelo padrão de cada IA conectada. */
  connected: Partial<Record<AiId, string>>;
  models: Record<AiId, string[]>;
  /** Quem atende no automático. */
  auto: { primary: string; fallback: string | null };
  /** A escolha salva não pode ser seguida como está (chave removida). */
  warning: string | null;
}) {
  const [state, action] = useToastAction(saveAiRouteAction);
  const [first, setFirst] = useState(primary ? valueOf(primary) : "");
  const [second, setSecond] = useState(fallback ? valueOf(fallback) : "");
  const formId = `rota-${task}`;
  const firstAi = first.split(":")[0];
  const options = (skip: string | undefined, current: { id: AiId; model: string | null } | null) =>
    AI_IDS.filter((id) => id !== skip && (connected[id] || id === current?.id)).map((id) => (
      <optgroup key={id} label={connected[id] ? AI_INFO[id].name : `${AI_INFO[id].name} (não conectada)`}>
        <option value={`${id}:`}>
          {AI_INFO[id].name}, modelo padrão{connected[id] ? ` (${aiModelLabel(connected[id])})` : ""}
        </option>
        {models[id].map((m) => (
          <option key={m} value={`${id}:${m}`}>
            {aiModelLabel(m)}
          </option>
        ))}
      </optgroup>
    ));
  return (
    <tr>
      <Td className="min-w-48">
        {name}
        {warning ? <span className="block text-sm text-warn">{warning}</span> : null}
      </Td>
      <Td className="min-w-56">
        <Select
          form={formId}
          name="primary"
          aria-label={`IA principal: ${name}`}
          value={first}
          onChange={(e) => {
            setFirst(e.target.value);
            if (!e.target.value || second.startsWith(`${e.target.value.split(":")[0]}:`)) setSecond("");
          }}
        >
          <option value="">Automática ({auto.primary})</option>
          {options(undefined, primary)}
        </Select>
      </Td>
      <Td className="min-w-56">
        <Select
          form={formId}
          name="fallback"
          aria-label={`IA reserva: ${name}`}
          value={second}
          disabled={!first}
          onChange={(e) => setSecond(e.target.value)}
        >
          <option value="">{first || !auto.fallback ? "Sem reserva" : `Automática (${auto.fallback})`}</option>
          {first ? options(firstAi, fallback) : null}
        </Select>
      </Td>
      <Td className="text-right">
        <ActionForm id={formId} action={action} state={state}>
          <input type="hidden" name="task" value={task} />
          <SubmitButton size="sm" variant="ghost" aria-label={`Salvar: ${name}`}>
            Salvar
          </SubmitButton>
        </ActionForm>
      </Td>
    </tr>
  );
}
