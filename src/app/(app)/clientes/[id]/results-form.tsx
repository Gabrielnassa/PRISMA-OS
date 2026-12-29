"use client";

import { ActionForm, FormMessage, SubmitButton } from "@/components/form";
import { useToastAction } from "@/components/toast";
import { Field, Input } from "@/components/ui";
import { decimalField } from "@/lib/decimal";
import type { MonthlyField, MonthlyNumbers } from "@/server/services/results";
import { saveNumbersAction } from "../../resultados/actions";

const GROUPS: Array<{ title: string; fields: Array<[MonthlyField, string, string]> }> = [
  {
    title: "Anúncios",
    fields: [
      ["adSpend", "Investimento (R$)", "Total gasto nas plataformas no mês."],
      ["adRevenue", "Receita dos anúncios (R$)", "Só as vendas que vieram de anúncio. Entra no ROAS."],
    ],
  },
  {
    title: "Receita",
    fields: [
      ["revenue", "Receita total (R$)", "Tudo o que o cliente faturou no mês."],
      ["grossMarginPct", "Margem bruta (%)", "O que sobra da venda depois do custo do produto. Ex.: 40."],
      ["mrr", "Receita recorrente (R$)", "Mensalidades ativas no fim do mês. Sem vendas avulsas."],
    ],
  },
  {
    title: "Custos de marketing e vendas",
    fields: [
      ["agencyFee", "Honorários da agência (R$)", "O que o cliente paga à agência."],
      ["teamCost", "Equipe de marketing (R$)", "Salários e freelancers do cliente. Zero, se não houver."],
      ["toolsCost", "Ferramentas (R$)", "Assinaturas de marketing e vendas."],
      ["salesCost", "Vendas (R$)", "Equipe comercial e comissões."],
    ],
  },
  {
    title: "Clientes",
    fields: [
      ["activeCustomersStart", "Ativos no início do mês", "Quantos já compravam ou assinavam no dia 1."],
      ["newCustomers", "Novos no mês", "Quantos compraram pela primeira vez."],
      ["cancelledCustomers", "Cancelaram no mês", "Dos ativos no início, quantos saíram."],
    ],
  },
];
const COUNTS = new Set<MonthlyField>(["activeCustomersStart", "newCustomers", "cancelledCustomers"]);

/** Números do mês. Vazio quer dizer "não sei", e a métrica fica em branco; zero é zero. */
export function ResultsForm({
  clientId,
  month,
  numbers,
  hints,
}: {
  clientId: string;
  month: string;
  numbers: MonthlyNumbers;
  /** Sugestões vindas do próprio sistema, por campo. */
  hints: Partial<Record<MonthlyField, string>>;
}) {
  const [state, action] = useToastAction(saveNumbersAction);
  const errors = state.status === "error" ? (state.fieldErrors ?? {}) : {};
  return (
    <ActionForm action={action} state={state} className="flex flex-col gap-5 p-4">
      <input type="hidden" name="clientId" value={clientId} />
      <input type="hidden" name="month" value={month} />
      {GROUPS.map((g) => (
        <fieldset key={g.title}>
          <legend className="mb-2 text-sm font-medium text-muted">{g.title}</legend>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {g.fields.map(([f, label, hint]) => (
              <Field
                key={f}
                label={label}
                htmlFor={`r-${f}`}
                error={errors[f]}
                hint={
                  <>
                    {hint}
                    {hints[f] ? <span className="block text-fg">{hints[f]}</span> : null}
                  </>
                }
              >
                <Input
                  id={`r-${f}`}
                  name={f}
                  inputMode={COUNTS.has(f) ? "numeric" : "decimal"}
                  defaultValue={decimalField(numbers[f])}
                  autoComplete="off"
                  className="tabular text-right font-mono"
                />
              </Field>
            ))}
          </div>
        </fieldset>
      ))}
      {state.status === "error" ? <FormMessage state={state} /> : null}
      <div>
        <SubmitButton variant="secondary">Salvar números</SubmitButton>
      </div>
    </ActionForm>
  );
}
