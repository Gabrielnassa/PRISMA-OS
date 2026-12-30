"use client";

import { useState } from "react";
import { ActionForm, FormMessage, SubmitButton } from "@/components/form";
import { useToastAction } from "@/components/toast";
import { Field, Input, Select } from "@/components/ui";
import { formatMoney } from "@/lib/ads/format";
import { MAX_BUDGET_CHANGE_PCT } from "@/lib/ads/verdict";
import { requestAdActionAction } from "../actions";

interface Target {
  id: string;
  level: "campaign" | "adset" | "ad";
  name: string;
  paused: boolean;
  dailyBudget: number | null;
}

const GROUPS = [
  ["campaign", "Campanha"],
  ["adset", "Conjuntos"],
  ["ad", "Anúncios"],
] as const;

/** Pausar, religar ou mudar a verba diária. Criação pede; a administração aplica direto ou aprova depois. */
export function ChangeForm({
  targets,
  currency,
  canApply,
}: {
  targets: Target[];
  currency: string;
  canApply: boolean;
}) {
  const [state, action] = useToastAction(requestAdActionAction);
  const [id, setId] = useState(targets[0]!.id);
  const [wanted, setWanted] = useState<"power" | "budget">("power");
  const target = targets.find((t) => t.id === id) ?? targets[0]!;
  const power = target.paused ? "resume" : "pause";
  const budget = wanted === "budget" && target.dailyBudget !== null;
  const label = budget ? "Mudar a verba" : target.paused ? "Religar" : "Pausar";
  return (
    <ActionForm
      action={action}
      state={state}
      resetOnSuccess
      className="flex max-w-3xl flex-col gap-4"
      confirmMessage={
        canApply ? `${label}: ${target.name}. A mudança vale na Meta na mesma hora e fica registrada.` : undefined
      }
      confirmLabel={label}
      danger={!budget && !target.paused}
    >
      <input type="hidden" name="op" value={canApply ? "apply" : "request"} />
      <div className="grid gap-4 sm:grid-cols-3">
        <Field label="Onde" htmlFor="mudar-onde">
          <Select id="mudar-onde" name="entityId" value={target.id} onChange={(e) => setId(e.target.value)}>
            {GROUPS.map(([level, name]) => {
              const items = targets.filter((t) => t.level === level);
              return items.length ? (
                <optgroup key={level} label={name}>
                  {items.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                    </option>
                  ))}
                </optgroup>
              ) : null;
            })}
          </Select>
        </Field>
        <Field label="O que fazer" htmlFor="mudar-o-que">
          <Select
            id="mudar-o-que"
            name="kind"
            value={budget ? "budget" : power}
            onChange={(e) => setWanted(e.target.value === "budget" ? "budget" : "power")}
          >
            <option value={power}>{target.paused ? "Religar" : "Pausar"}</option>
            {target.dailyBudget !== null ? <option value="budget">Mudar a verba diária</option> : null}
          </Select>
        </Field>
        {budget ? (
          <Field
            label="Nova verba diária"
            htmlFor="mudar-verba"
            hint={`Hoje: ${formatMoney(target.dailyBudget, currency)}. Até ${MAX_BUDGET_CHANGE_PCT}% por vez.`}
          >
            <Input id="mudar-verba" name="dailyBudget" inputMode="decimal" required />
          </Field>
        ) : null}
      </div>
      <Field label="Motivo (opcional)" htmlFor="mudar-motivo">
        <Input id="mudar-motivo" name="reason" maxLength={500} />
      </Field>
      <div className="flex flex-wrap items-center gap-3">
        <SubmitButton size="sm" variant="secondary" pendingText={canApply ? "Aplicando..." : "Enviando..."}>
          {canApply ? `${label} na Meta` : "Pedir aprovação"}
        </SubmitButton>
        {!canApply ? (
          <span className="text-sm text-muted">A administração decide antes de qualquer mudança.</span>
        ) : null}
      </div>
      {state.status === "error" ? <FormMessage state={state} /> : null}
    </ActionForm>
  );
}
