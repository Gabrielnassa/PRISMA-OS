"use server";

import { refresh } from "next/cache";
import { requireAuth } from "@/server/auth/next";
import { runAction, str, type ActionState } from "@/server/actions";
import { ValidationError } from "@/server/errors";
import { parseDecimal } from "@/lib/decimal";
import { MONTHLY_FIELDS, saveMonthlyNumbers, type MonthlyNumbers } from "@/server/services/results";
import { closeNpsSurvey, createNpsSurvey, deleteNpsResponse, type NpsKind } from "@/server/services/nps";

export async function saveNumbersAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const auth = await requireAuth();
  return runAction(async () => {
    const numbers = {} as MonthlyNumbers;
    const invalid: Record<string, string> = {};
    for (const f of MONTHLY_FIELDS) {
      const raw = str(form, f).trim();
      numbers[f] = raw ? parseDecimal(raw) : null;
      if (raw && numbers[f] === null) invalid[f] = "Número inválido.";
    }
    if (Object.keys(invalid).length) throw new ValidationError("Revise os campos destacados.", invalid);
    await saveMonthlyNumbers(auth, str(form, "clientId"), str(form, "month"), numbers);
    refresh();
    return { message: "Números do mês salvos." };
  });
}

export async function createSurveyAction(
  _prev: ActionState<{ url: string }>,
  form: FormData,
): Promise<ActionState<{ url: string }>> {
  const auth = await requireAuth();
  return runAction(async () => {
    const days = Number(str(form, "days"));
    const r = await createNpsSurvey(auth, {
      clientId: str(form, "clientId"),
      title: str(form, "title"),
      kind: str(form, "kind") as NpsKind,
      days: Number.isInteger(days) ? days : 30,
    });
    refresh();
    return { data: { url: r.url } };
  });
}

export async function closeSurveyAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const auth = await requireAuth();
  return runAction(async () => {
    await closeNpsSurvey(auth, str(form, "surveyId"));
    refresh();
    return { message: "Link encerrado." };
  });
}

export async function deleteResponseAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const auth = await requireAuth();
  return runAction(async () => {
    await deleteNpsResponse(auth, str(form, "responseId"));
    refresh();
    return { message: "Resposta excluída." };
  });
}
