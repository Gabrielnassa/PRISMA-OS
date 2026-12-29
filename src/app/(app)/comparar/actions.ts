"use server";

import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { requireAuth } from "@/server/auth/next";
import { runAction, str, type ActionState } from "@/server/actions";
import { runComparison, voteComparison, type CompareTask } from "@/server/services/ai-comparisons";
import type { Objective } from "@/lib/content/document";

export async function compareAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const auth = await requireAuth();
  let id = "";
  const result = await runAction<undefined>(async () => {
    const r = await runComparison(auth, {
      id: str(form, "requestKey"),
      clientId: str(form, "clientId"),
      task: str(form, "task") as CompareTask,
      objective: str(form, "objective") as Objective,
      text: str(form, "text"),
      candidates: form.getAll("candidates").map((v) => {
        const [ai = "", ...model] = String(v).split(":");
        return { id: ai, model: model.join(":") };
      }),
    });
    id = r.id;
  });
  if (id) redirect(`/comparar?c=${id}`);
  return result;
}

export async function voteAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const auth = await requireAuth();
  return runAction(async () => {
    await voteComparison(auth, str(form, "id"), str(form, "label"));
    refresh();
    return { message: "Voto registrado." };
  });
}
