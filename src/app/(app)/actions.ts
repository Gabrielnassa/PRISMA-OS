"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { revokeSession, SESSION_COOKIE } from "@/server/auth/service";
import { clearSessionCookie, requireAuth } from "@/server/auth/next";
import { refresh } from "next/cache";
import { runAction, type ActionState } from "@/server/actions";
import { hideFirstSteps } from "@/server/services/first-steps";

export async function logoutAction(): Promise<void> {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  if (token) await revokeSession(token);
  await clearSessionCookie();
  redirect("/login");
}

export async function hideFirstStepsAction(): Promise<ActionState> {
  const auth = await requireAuth();
  return runAction(async () => {
    await hideFirstSteps(auth);
    refresh();
    return { message: "Guia escondido." };
  });
}
