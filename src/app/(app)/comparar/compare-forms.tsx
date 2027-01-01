"use client";

import { useServerAction } from "@/components/server-action";
import { ActionForm, FormMessage, SubmitButton } from "@/components/form";
import { useToastAction } from "@/components/toast";
import { Field, Select, Textarea } from "@/components/ui";
import { compareAction, voteAction } from "./actions";

export interface ModelOption {
  value: string;
  label: string;
  checked: boolean;
}

export function CompareForm({
  requestKey,
  clients,
  defaultClientId,
  tasks,
  objectives,
  groups,
}: {
  requestKey: string;
  clients: Array<{ id: string; name: string }>;
  defaultClientId: string;
  tasks: Array<[string, string]>;
  objectives: Array<[string, string]>;
  groups: Array<{ ai: string; models: ModelOption[] }>;
}) {
  const [state, action] = useServerAction(compareAction);
  const err = (k: string) => (state.status === "error" ? state.fieldErrors?.[k] : undefined);
  return (
    <ActionForm action={action} state={state} className="grid gap-4 md:grid-cols-3">
      <input type="hidden" name="requestKey" value={requestKey} />
      <Field label="Cliente" htmlFor="cmp-client" error={err("clientId")}>
        <Select id="cmp-client" name="clientId" defaultValue={defaultClientId} required>
          <option value="" disabled>
            Selecione o cliente...
          </option>
          {clients.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </Select>
      </Field>
      <Field label="Tarefa" htmlFor="cmp-task" error={err("task")}>
        <Select id="cmp-task" name="task">
          {tasks.map(([id, label]) => (
            <option key={id} value={id}>
              {label}
            </option>
          ))}
        </Select>
      </Field>
      <Field label="Objetivo" htmlFor="cmp-objective" error={err("objective")}>
        <Select id="cmp-objective" name="objective">
          {objectives.map(([id, label]) => (
            <option key={id} value={id}>
              {label}
            </option>
          ))}
        </Select>
      </Field>
      <Field
        label="Pedido"
        htmlFor="cmp-text"
        error={err("text")}
        hint="O mesmo pedido vai para todas, com a marca e a memória do cliente."
        className="md:col-span-3"
      >
        <Textarea id="cmp-text" name="text" required minLength={10} maxLength={2000} className="min-h-24" />
      </Field>
      <fieldset className="md:col-span-3" aria-describedby={err("candidates") ? "cmp-models-error" : undefined}>
        <legend className="mb-1.5 text-base font-medium text-fg">Modelos (2 ou 3)</legend>
        <div className="grid gap-x-6 gap-y-3 sm:grid-cols-2 lg:grid-cols-4">
          {groups.map((g) => (
            <div key={g.ai} className="flex flex-col gap-1.5">
              <div className="text-sm text-muted">{g.ai}</div>
              {g.models.map((m) => (
                <label key={m.value} className="flex items-center gap-2 text-base text-fg max-md:min-h-11">
                  <input type="checkbox" name="candidates" value={m.value} defaultChecked={m.checked} />
                  {m.label}
                </label>
              ))}
            </div>
          ))}
        </div>
        {err("candidates") ? (
          <p id="cmp-models-error" role="alert" className="mt-1 text-sm text-danger">
            {err("candidates")}
          </p>
        ) : null}
      </fieldset>
      <div className="flex flex-wrap items-center gap-3 md:col-span-3">
        <SubmitButton pendingText="Comparando... pode levar até 1 minuto">Comparar</SubmitButton>
        <span className="text-sm text-muted">
          Cada modelo é uma chamada paga e conta no teto do cliente. O consumo aparece em Custos.
        </span>
      </div>
      <div className="md:col-span-3">
        <FormMessage state={state} />
      </div>
    </ActionForm>
  );
}

export function VoteButton({ id, label }: { id: string; label: string }) {
  const [state, action] = useToastAction(voteAction);
  return (
    <ActionForm action={action} state={state}>
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="label" value={label} />
      <SubmitButton size="sm" variant="secondary" pendingText="Votando...">
        Escolher a {label}
      </SubmitButton>
      {state.status === "error" ? (
        <p role="alert" className="mt-1 text-sm text-danger">
          {state.message}
        </p>
      ) : null}
    </ActionForm>
  );
}
