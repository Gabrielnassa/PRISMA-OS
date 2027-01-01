"use server";

import { refresh } from "next/cache";
import { requireAuth } from "@/server/auth/next";
import { runAction, str, type ActionState } from "@/server/actions";
import { moveEditorialItem } from "@/server/services/editorial";
import { movePublicationsToDay } from "@/server/services/publications";
import { createCalendarFeed, revokeCalendarFeed } from "@/server/services/calendar-feed";

export async function createFeedAction(
  _prev: ActionState<{ url: string }>,
  _form: FormData,
): Promise<ActionState<{ url: string }>> {
  const auth = await requireAuth();
  return runAction(async () => {
    const url = await createCalendarFeed(auth);
    refresh();
    return { data: { url } };
  });
}

export async function revokeFeedAction(_prev: ActionState, _form: FormData): Promise<ActionState> {
  const auth = await requireAuth();
  return runAction(async () => {
    await revokeCalendarFeed(auth);
    refresh();
    return { message: "Endereço da agenda desativado." };
  });
}

/** Muda de dia uma pauta ou as publicações agendadas de uma peça. */
export async function moveEntryAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const auth = await requireAuth();
  return runAction(async () => {
    const day = str(form, "day");
    const ids = str(form, "ids").split(",");
    if (str(form, "kind") === "publicacao") await movePublicationsToDay(auth, ids, day);
    else await moveEditorialItem(auth, ids[0]!, day);
    refresh();
    return { message: `Mudou para ${day.slice(8)}/${day.slice(5, 7)}.` };
  });
}
