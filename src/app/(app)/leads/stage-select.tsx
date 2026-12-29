"use client";

import { useState } from "react";
import { ActionForm, SubmitButton } from "@/components/form";
import { useToastAction } from "@/components/toast";
import { cx, inputClass } from "@/components/ui";
import { LEAD_STAGES, STAGE_LABELS, type LeadStage } from "@/lib/leads/stages";
import { moveLeadAction } from "./actions";

/**
 * Troca de etapa na própria linha. Escolher não grava: aparece o botão Mover,
 * para quem usa o teclado percorrer as opções sem disparar a mudança. Perda
 * pede o motivo.
 */
export function StageSelect({ leadId, name, stage }: { leadId: string; name: string; stage: LeadStage }) {
  const [state, action] = useToastAction(moveLeadAction);
  // Escolha feita a partir de uma etapa; quando a etapa muda no servidor, ela deixa de valer.
  const [pick, setPick] = useState<{ from: LeadStage; to: LeadStage } | null>(null);
  const to = pick?.from === stage ? pick.to : stage;
  return (
    <ActionForm action={action} state={state} className="flex flex-wrap items-center gap-1.5">
      <input type="hidden" name="leadId" value={leadId} />
      <select
        name="stage"
        aria-label={`Etapa de ${name}`}
        value={to}
        onChange={(e) => setPick({ from: stage, to: e.target.value as LeadStage })}
        className={cx(inputClass, "seta h-7 w-28 pr-7 max-md:h-11")}
      >
        {LEAD_STAGES.map((s) => (
          <option key={s} value={s}>
            {STAGE_LABELS[s]}
          </option>
        ))}
      </select>
      {to !== stage ? (
        <>
          {to === "perdido" ? (
            <input
              name="lostReason"
              aria-label="Motivo da perda"
              placeholder="Motivo"
              required
              minLength={2}
              maxLength={300}
              className={cx(inputClass, "h-7 w-36 max-md:h-11")}
            />
          ) : null}
          <SubmitButton variant="secondary" size="sm" pendingText="Movendo...">
            Mover
          </SubmitButton>
        </>
      ) : null}
      {state.status === "error" ? (
        <p role="alert" className="w-full text-sm text-danger">
          {state.message}
        </p>
      ) : null}
    </ActionForm>
  );
}
