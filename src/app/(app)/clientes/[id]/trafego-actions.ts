"use server";

import { refresh } from "next/cache";
import { requireAuth } from "@/server/auth/next";
import { runAction, str, type ActionState } from "@/server/actions";
import { linkAdAccount, saveAdGoals, unlinkAdAccount, type SaveGoalsInput } from "@/server/services/ads-accounts";
import { ValidationError } from "@/server/errors";
import { isAdPlatform } from "@/lib/ads/platforms";
import { THRESHOLD_FIELDS } from "@/lib/ads/goals";

export async function linkAdAccountAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const auth = await requireAuth();
  return runAction(async () => {
    const [platform, externalId = ""] = str(form, "account").split(":");
    if (!isAdPlatform(platform)) throw new ValidationError("Escolha a conta de anúncios.");
    await linkAdAccount(auth, str(form, "clientId"), externalId, platform);
    refresh();
    return { message: "Conta ligada. A leitura dos últimos 90 dias já começou." };
  });
}

export async function unlinkAdAccountAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const auth = await requireAuth();
  return runAction(async () => {
    await unlinkAdAccount(auth, str(form, "accountId"));
    refresh();
    return { message: "Conta desligada." };
  });
}

export async function saveAdGoalsAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const auth = await requireAuth();
  return runAction(async () => {
    await saveAdGoals(auth, str(form, "clientId"), {
      resultType: str(form, "resultType") as SaveGoalsInput["resultType"],
      currency: str(form, "currency"),
      targetCostPerResult: str(form, "targetCostPerResult"),
      targetRoas: str(form, "targetRoas"),
      monthlyBudget: str(form, "monthlyBudget"),
      thresholds: Object.fromEntries(THRESHOLD_FIELDS.map((f) => [f.key, str(form, f.key)])),
    });
    refresh();
    return { message: "Meta salva. Os vereditos foram recalculados." };
  });
}
