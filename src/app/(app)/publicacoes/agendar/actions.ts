"use server";

import { refresh } from "next/cache";
import { requireAuth } from "@/server/auth/next";
import { runAction, str, type ActionState } from "@/server/actions";
import { refreshPostHistory, scheduleApproved } from "@/server/services/best-time";
import { ValidationError } from "@/server/errors";

/** "AAAA-MM-DDTHH:MM" do campo, no horário de Brasília. */
const toIso = (local: string) => (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(local) ? `${local}:00-03:00` : local);

export async function schedulePlanAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const auth = await requireAuth();
  return runAction(async () => {
    const items = form
      .getAll("piece")
      .map(String)
      .map((contentId) => ({ contentId, when: toIso(str(form, `when-${contentId}`)) }));
    const r = await scheduleApproved(auth, str(form, "clientId"), items);
    refresh();
    const done = r.scheduled === 1 ? "1 peça agendada." : `${r.scheduled} peças agendadas.`;
    if (r.problems.length) throw new ValidationError(`${r.scheduled ? `${done} ` : ""}${r.problems.join(" ")}`);
    return { message: done };
  });
}

export async function refreshHistoryAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const auth = await requireAuth();
  return runAction(async () => {
    const { posts } = await refreshPostHistory(auth, str(form, "clientId"));
    refresh();
    return { message: posts === 1 ? "1 post lido do perfil." : `${posts} posts lidos do perfil.` };
  });
}
