"use server";

import { refresh } from "next/cache";
import { cookies } from "next/headers";
import { requireAuth } from "@/server/auth/next";
import { runAction, str, type ActionState } from "@/server/actions";
import { COLUMN_IDS, COLUMNS_COOKIE, parseColumns } from "@/lib/ads/columns";
import { requestAdsSync } from "@/server/services/ads-sync";
import { explainDiagnosis, setDiagnosisStatus, type DiagnosisStatus } from "@/server/services/ads-diagnoses";

/** Colunas visíveis: preferência de quem vê, guardada no navegador por um ano. */
export async function saveColumnsAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  await requireAuth();
  return runAction(async () => {
    const chosen = form.getAll("coluna").map(String);
    const store = await cookies();
    if (str(form, "op") === "padrao" || chosen.length === 0) store.delete(COLUMNS_COOKIE);
    else
      store.set(COLUMNS_COOKIE, parseColumns(COLUMN_IDS.filter((c) => chosen.includes(c)).join(".")).join("."), {
        path: "/",
        maxAge: 365 * 24 * 3600,
        sameSite: "lax",
        httpOnly: true,
      });
    refresh();
    return { message: "Colunas atualizadas." };
  });
}

export async function syncAdsAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const auth = await requireAuth();
  return runAction(async () => {
    await requestAdsSync(auth, str(form, "accountId"));
    refresh();
    return { message: "Atualização pedida. Os números aparecem em alguns minutos." };
  });
}

const STATUS_MESSAGES: Record<DiagnosisStatus, string> = {
  done: "Marcado como feito.",
  dismissed: "Recomendação descartada.",
  open: "Recomendação reaberta.",
};

export async function diagnosisStatusAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const auth = await requireAuth();
  return runAction(async () => {
    const status = str(form, "status") as DiagnosisStatus;
    await setDiagnosisStatus(auth, str(form, "diagnosisId"), status);
    refresh();
    return { message: STATUS_MESSAGES[status] };
  });
}

export async function explainDiagnosisAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const auth = await requireAuth();
  return runAction(async () => {
    await explainDiagnosis(auth, str(form, "diagnosisId"));
    refresh();
    return { message: "Explicação pronta." };
  });
}
