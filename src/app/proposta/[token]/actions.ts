"use server";

import { refresh } from "next/cache";
import { bool, runAction, str, type ActionState } from "@/server/actions";
import { requestMeta } from "@/server/auth/next";
import { decideProposal } from "@/server/services/proposals";

/** Resposta do cliente (sem login; o token do link é a autorização). */
export async function decideProposalAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ip } = await requestMeta();
    await decideProposal(
      str(form, "token"),
      {
        decision: str(form, "decision"),
        name: str(form, "name"),
        document: str(form, "document"),
        agree: bool(form, "agree"),
        note: str(form, "note"),
      },
      { ip },
    );
    refresh();
  });
}
