"use client";

import { ActionForm, FormMessage, SubmitButton } from "@/components/form";
import { useToastAction } from "@/components/toast";
import { diagnosisStatusAction, explainDiagnosisAction } from "../actions";

/** Feito, Descartar ou Reabrir: registra a decisão da equipe. Nada muda na plataforma. */
export function DiagnosisActions({ diagnosisId, handled }: { diagnosisId: string; handled: boolean }) {
  const [state, action] = useToastAction(diagnosisStatusAction);
  return (
    <ActionForm action={action} state={state} className="flex flex-wrap items-center gap-2">
      <input type="hidden" name="diagnosisId" value={diagnosisId} />
      {handled ? (
        <SubmitButton size="sm" variant="secondary" name="status" value="open">
          Reabrir
        </SubmitButton>
      ) : (
        <>
          <SubmitButton size="sm" name="status" value="done">
            Feito
          </SubmitButton>
          <SubmitButton size="sm" variant="secondary" name="status" value="dismissed">
            Descartar
          </SubmitButton>
        </>
      )}
      <FormError state={state} />
    </ActionForm>
  );
}

export function ExplainButton({ diagnosisId, again }: { diagnosisId: string; again: boolean }) {
  const [state, action] = useToastAction(explainDiagnosisAction);
  return (
    <ActionForm action={action} state={state} className="flex flex-col items-start gap-2">
      <input type="hidden" name="diagnosisId" value={diagnosisId} />
      <SubmitButton size="sm" variant="secondary" pendingText="Escrevendo...">
        {again ? "Explicar de novo" : "Explicar com IA"}
      </SubmitButton>
      <FormError state={state} />
    </ActionForm>
  );
}

function FormError({ state }: { state: Parameters<typeof FormMessage>[0]["state"] }) {
  return state.status === "error" ? <FormMessage state={state} /> : null;
}
