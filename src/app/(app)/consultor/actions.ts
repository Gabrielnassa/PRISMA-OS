"use server";

import { requireAuth } from "@/server/auth/next";
import { runAction, type ActionState } from "@/server/actions";
import {
  askConsultant,
  closeConversation,
  consultantView,
  requestTeamAnalysis,
  type ConsultantView,
} from "@/server/services/consultant";

type Target = { clientId: string; contentId: string | null };

export async function askAction(t: Target & { id: string; question: string }): Promise<ActionState<ConsultantView>> {
  const auth = await requireAuth();
  return runAction(async () => {
    await askConsultant(auth, t);
    return { data: await consultantView(auth, t.clientId, t.contentId) };
  });
}

export async function teamAction(t: Target): Promise<ActionState<ConsultantView>> {
  const auth = await requireAuth();
  return runAction(async () => {
    await requestTeamAnalysis(auth, t.clientId);
    return { data: await consultantView(auth, t.clientId, t.contentId) };
  });
}

export async function closeAction(t: Target): Promise<ActionState<ConsultantView>> {
  const auth = await requireAuth();
  return runAction(async () => {
    await closeConversation(auth, t.clientId);
    return { data: await consultantView(auth, t.clientId, t.contentId) };
  });
}
