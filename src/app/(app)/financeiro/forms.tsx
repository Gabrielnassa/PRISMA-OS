"use client";

import { ActionForm, FormMessage, SubmitButton } from "@/components/form";
import { useToastAction } from "@/components/toast";
import { Field, Input, Select } from "@/components/ui";
import type { Contract } from "@/server/services/finance";
import { addChargeAction, addExpenseAction, chargeAction, saveContractAction, saveUsdRateAction } from "./actions";

type Client = { id: string; name: string };

/** Data em que o dinheiro entrou e o botão, na própria linha da cobrança. */
export function PayForm({ id, today, label }: { id: string; today: string; label: string }) {
  const [state, action] = useToastAction(chargeAction);
  return (
    <ActionForm action={action} state={state} className="flex items-center justify-end gap-2">
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="op" value="pagar" />
      <Input
        type="date"
        name="paidOn"
        defaultValue={today}
        max={today}
        aria-label={`Data do pagamento de ${label}`}
        className="w-36"
      />
      <SubmitButton size="sm" variant="secondary" pendingText="Salvando...">
        Recebi
      </SubmitButton>
      {state.status === "error" ? <FormMessage state={state} /> : null}
    </ActionForm>
  );
}

export function ChargeForm({ clients, dueOn }: { clients: Client[]; dueOn: string }) {
  const [state, action] = useToastAction(addChargeAction);
  const errors = state.status === "error" ? state.fieldErrors : undefined;
  return (
    <ActionForm action={action} state={state} resetOnSuccess className="grid gap-3 p-4 sm:grid-cols-2">
      <Field label="Cliente" htmlFor="cob-cliente" error={errors?.clientId}>
        <Select id="cob-cliente" name="clientId" defaultValue="" required>
          <option value="" disabled>
            Escolha...
          </option>
          {clients.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </Select>
      </Field>
      <Field label="Descrição" htmlFor="cob-descricao" error={errors?.description}>
        <Input id="cob-descricao" name="description" maxLength={200} placeholder="Ensaio de fotos" required />
      </Field>
      <Field label="Valor (R$)" htmlFor="cob-valor" error={errors?.amount}>
        <Input id="cob-valor" name="amount" inputMode="decimal" required />
      </Field>
      <Field label="Vencimento" htmlFor="cob-vencimento" error={errors?.dueOn}>
        <Input id="cob-vencimento" name="dueOn" type="date" defaultValue={dueOn} required />
      </Field>
      <div className="sm:col-span-2">
        <SubmitButton size="sm" variant="secondary" pendingText="Salvando...">
          Registrar cobrança
        </SubmitButton>
      </div>
      {state.status === "error" && !errors ? <FormMessage state={state} /> : null}
    </ActionForm>
  );
}

export function ExpenseForm({ clients, month }: { clients: Client[]; month: string }) {
  const [state, action] = useToastAction(addExpenseAction);
  const errors = state.status === "error" ? state.fieldErrors : undefined;
  return (
    <ActionForm action={action} state={state} resetOnSuccess className="grid gap-3 p-4 sm:grid-cols-2">
      <input type="hidden" name="month" value={month} />
      <Field label="Descrição" htmlFor="desp-descricao" error={errors?.description}>
        <Input id="desp-descricao" name="description" maxLength={200} placeholder="Editor de vídeo" required />
      </Field>
      <Field label="Valor (R$)" htmlFor="desp-valor" error={errors?.amount}>
        <Input id="desp-valor" name="amount" inputMode="decimal" required />
      </Field>
      <Field label="De quem é" htmlFor="desp-cliente">
        <Select id="desp-cliente" name="clientId" defaultValue="">
          <option value="">Da agência</option>
          {clients.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </Select>
      </Field>
      <label className="flex items-center gap-2 self-end pb-2 text-base text-fg">
        <input type="checkbox" name="monthly" /> Repetir todo mês
      </label>
      <div className="sm:col-span-2">
        <SubmitButton size="sm" variant="secondary" pendingText="Salvando...">
          Registrar despesa
        </SubmitButton>
      </div>
      {state.status === "error" && !errors ? <FormMessage state={state} /> : null}
    </ActionForm>
  );
}

export function UsdRateForm({ value }: { value: number | null }) {
  const [state, action] = useToastAction(saveUsdRateAction);
  const errors = state.status === "error" ? state.fieldErrors : undefined;
  return (
    <ActionForm action={action} state={state} className="flex flex-wrap items-end gap-3">
      <Field
        label="Cotação do dólar (R$)"
        htmlFor="cotacao"
        hint="Usada para somar o custo de IA à margem."
        error={errors?.usdBrl}
      >
        <Input
          id="cotacao"
          name="usdBrl"
          inputMode="decimal"
          defaultValue={value === null ? "" : value.toLocaleString("pt-BR", { maximumFractionDigits: 4 })}
          placeholder="5,40"
        />
      </Field>
      <div className="mb-6">
        <SubmitButton size="sm" variant="secondary" pendingText="Salvando...">
          Salvar
        </SubmitButton>
      </div>
    </ActionForm>
  );
}

export function ContractForm({ contract: c, today }: { contract: Contract; today: string }) {
  const [state, action] = useToastAction(saveContractAction);
  const errors = state.status === "error" ? state.fieldErrors : undefined;
  const id = (name: string) => `${name}-${c.clientId}`;
  return (
    <ActionForm action={action} state={state} className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
      <input type="hidden" name="clientId" value={c.clientId} />
      <Field label="Mensalidade (R$)" htmlFor={id("valor")} error={errors?.monthlyFee}>
        <Input
          id={id("valor")}
          name="monthlyFee"
          inputMode="decimal"
          defaultValue={c.monthlyFee?.toLocaleString("pt-BR", { minimumFractionDigits: 2 }) ?? ""}
          required
        />
      </Field>
      <Field label="Dia do vencimento" htmlFor={id("dia")} error={errors?.dueDay}>
        <Input id={id("dia")} name="dueDay" type="number" min={1} max={31} defaultValue={c.dueDay ?? 10} required />
      </Field>
      <Field label="Começo" htmlFor={id("comeco")} error={errors?.startsOn}>
        <Input id={id("comeco")} name="startsOn" type="date" defaultValue={c.startsOn ?? today} required />
      </Field>
      <Field label="Fim (opcional)" htmlFor={id("fim")} error={errors?.endsOn}>
        <Input id={id("fim")} name="endsOn" type="date" defaultValue={c.endsOn ?? ""} />
      </Field>
      <div className="sm:col-span-2 lg:col-span-3">
        <Field label="Observações (opcional)" htmlFor={id("notas")} error={errors?.notes}>
          <Input id={id("notas")} name="notes" maxLength={1000} defaultValue={c.notes} />
        </Field>
      </div>
      <div className="flex items-end pb-0.5">
        <SubmitButton size="sm" pendingText="Salvando...">
          Salvar contrato
        </SubmitButton>
      </div>
    </ActionForm>
  );
}
