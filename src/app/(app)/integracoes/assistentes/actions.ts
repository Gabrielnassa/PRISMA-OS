"use server";

import { refresh } from "next/cache";
import { runAction, str, type ActionState } from "@/server/actions";
import { requireAuth } from "@/server/auth/next";
import { revokeConnection } from "@/server/mcp/oauth";

export async function revokeConnectionAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const auth = await requireAuth();
  const result: ActionState = await runAction<undefined>(async () => {
    await revokeConnection(auth, str(form, "id"));
    return { message: "Acesso encerrado." };
  });
  if (result.status === "ok") refresh();
  return result;
}
