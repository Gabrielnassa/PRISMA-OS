"use client";

import { useState } from "react";
import { ActionForm, FormMessage, SubmitButton } from "@/components/form";
import { useToastAction } from "@/components/toast";
import { Field, Input, Select } from "@/components/ui";
import { DEFAULT_THRESHOLDS, THRESHOLD_FIELDS, type Thresholds } from "@/lib/ads/goals";
import { costLabel, RESULT_LABELS, RESULT_TYPES, type ResultType } from "@/lib/ads/results";
import { linkAdAccountAction, saveAdGoalsAction } from "./trafego-actions";

export function LinkAccountForm({
  clientId,
  accounts,
}: {
  clientId: string;
  accounts: Array<{ externalId: string; label: string }>;
}) {
  const [state, action] = useToastAction(linkAdAccountAction);
  return (
    <ActionForm action={action} state={state} className="flex flex-col gap-3">
      <input type="hidden" name="clientId" value={clientId} />
      <div className="flex flex-wrap items-end gap-2">
        <Field label="Conta de anúncios" htmlFor="conta-anuncios" className="w-full max-w-md">
          <Select id="conta-anuncios" name="externalId" defaultValue="" required>
            <option value="" disabled>
              Escolha a conta...
            </option>
            {accounts.map((a) => (
              <option key={a.externalId} value={a.externalId}>
                {a.label}
              </option>
            ))}
          </Select>
        </Field>
        <SubmitButton pendingText="Ligando...">Ligar conta</SubmitButton>
      </div>
      {state.status === "error" ? <FormMessage state={state} /> : null}
    </ActionForm>
  );
}

const decimal = (v: number | null) => (v === null ? "" : String(v).replace(".", ","));

export function GoalsForm({
  clientId,
  currencies,
  initial,
}: {
  clientId: string;
  /** Moedas das contas do cliente. */
  currencies: string[];
  initial: {
    resultType: ResultType;
    currency: string;
    targetCostPerResult: number | null;
    targetRoas: number | null;
    monthlyBudget: number | null;
    thresholds: Thresholds;
  } | null;
}) {
  const [state, action] = useToastAction(saveAdGoalsAction);
  const [type, setType] = useState<ResultType>(initial?.resultType ?? "lead");
  const err = (k: string) => (state.status === "error" ? state.fieldErrors?.[k] : undefined);
  const currency = initial?.currency ?? currencies[0] ?? "BRL";
  const options = [...new Set([currency, ...currencies])];
  const custom = THRESHOLD_FIELDS.filter(
    (f) => initial && initial.thresholds[f.key] !== DEFAULT_THRESHOLDS[f.key],
  ).length;
  return (
    <ActionForm action={action} state={state} className="flex flex-col gap-4">
      <input type="hidden" name="clientId" value={clientId} />
      <div className="grid max-w-3xl gap-4 sm:grid-cols-2 lg:grid-cols-3">
        <Field label="Resultado buscado" htmlFor="meta-resultado" error={err("resultType")}>
          <Select
            id="meta-resultado"
            name="resultType"
            value={type}
            onChange={(e) => setType(e.target.value as ResultType)}
          >
            {RESULT_TYPES.map((t) => (
              <option key={t} value={t}>
                {RESULT_LABELS[t].many}
              </option>
            ))}
          </Select>
        </Field>
        <Field
          label={`${costLabel(type)} desejado`}
          htmlFor="meta-custo"
          hint={`Quanto vale pagar por ${RESULT_LABELS[type].one}.`}
          error={err("targetCostPerResult")}
        >
          <Input
            id="meta-custo"
            name="targetCostPerResult"
            inputMode="decimal"
            autoComplete="off"
            defaultValue={decimal(initial?.targetCostPerResult ?? null)}
            placeholder="25,00"
            className="font-mono"
          />
        </Field>
        {type === "purchase" ? (
          <Field
            label="ROAS desejado"
            htmlFor="meta-roas"
            hint="Venda dividida pelo gasto. Se preenchido, vale no lugar do CPA."
            error={err("targetRoas")}
          >
            <Input
              id="meta-roas"
              name="targetRoas"
              inputMode="decimal"
              autoComplete="off"
              defaultValue={decimal(initial?.targetRoas ?? null)}
              placeholder="3,00"
              className="font-mono"
            />
          </Field>
        ) : null}
        <Field
          label="Verba do mês"
          htmlFor="meta-verba"
          hint="Combinada com o cliente, para o ritmo do gasto."
          error={err("monthlyBudget")}
        >
          <Input
            id="meta-verba"
            name="monthlyBudget"
            inputMode="decimal"
            autoComplete="off"
            defaultValue={decimal(initial?.monthlyBudget ?? null)}
            placeholder="3.000,00"
            className="font-mono"
          />
        </Field>
        {options.length > 1 ? (
          <Field label="Moeda" htmlFor="meta-moeda" error={err("currency")}>
            <Select id="meta-moeda" name="currency" defaultValue={currency}>
              {options.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </Select>
          </Field>
        ) : (
          <input type="hidden" name="currency" value={currency} />
        )}
      </div>
      <details>
        <summary className="cursor-pointer text-base text-accent hover:underline">
          Regras do veredito{custom ? ` (${custom === 1 ? "1 alterada" : `${custom} alteradas`})` : ""}
        </summary>
        <p className="mt-2 text-base text-muted">Os padrões servem para a maioria. Vazio volta ao padrão.</p>
        <div className="mt-3 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {THRESHOLD_FIELDS.map((f) => (
            <Field key={f.key} label={f.label} htmlFor={`regra-${f.key}`} hint={f.hint} error={err(f.key)}>
              <Input
                id={`regra-${f.key}`}
                name={f.key}
                type="number"
                step={f.step ?? 1}
                min={0}
                defaultValue={
                  initial && initial.thresholds[f.key] !== DEFAULT_THRESHOLDS[f.key] ? initial.thresholds[f.key] : ""
                }
                placeholder={String(DEFAULT_THRESHOLDS[f.key])}
                className="font-mono"
              />
            </Field>
          ))}
        </div>
      </details>
      <div className="flex flex-wrap items-center gap-3">
        <SubmitButton variant="secondary">Salvar meta</SubmitButton>
        {state.status === "error" && !state.fieldErrors ? <FormMessage state={state} /> : null}
      </div>
    </ActionForm>
  );
}
