"use server";

import { redirect } from "next/navigation";
import { login } from "@/server/auth/service";
import { requestMeta, setSessionCookie } from "@/server/auth/next";
import { runAction, str, type ActionState } from "@/server/actions";
import { runSetup } from "@/server/services/setup";

export async function setupAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const meta = await requestMeta();
  const result = await runAction(async () => {
    const password = str(form, "password");
    const { email } = await runSetup({
      code: str(form, "code"),
      organizationName: str(form, "organizationName"),
      ownerName: str(form, "ownerName"),
      ownerEmail: str(form, "ownerEmail"),
      password,
      passwordAgain: str(form, "passwordAgain"),
    });
    const { token, expiresAt } = await login({ email, password, ip: meta.ip, userAgent: meta.userAgent });
    await setSessionCookie(token, expiresAt);
  });
  if (result.status === "ok") redirect("/");
  return result;
}
