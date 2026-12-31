"use server";

import { redirect } from "next/navigation";
import { completeLogin, login } from "@/server/auth/service";
import {
  clearChallengeCookie,
  getChallenge,
  requestMeta,
  setChallengeCookie,
  setSessionCookie,
} from "@/server/auth/next";
import { runAction, str, type ActionState } from "@/server/actions";
import { safeNextPath } from "@/lib/safe-redirect";

export async function loginAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const meta = await requestMeta();
  let needsCode = false;
  const result = await runAction(async () => {
    const r = await login({
      email: str(form, "email"),
      password: str(form, "password"),
      ip: meta.ip,
      userAgent: meta.userAgent,
    });
    needsCode = "challenge" in r;
    if ("challenge" in r) await setChallengeCookie(r.challenge, r.expiresAt);
    else await setSessionCookie(r.token, r.expiresAt);
  });
  const next = safeNextPath(str(form, "next"));
  if (result.status === "ok") redirect(needsCode ? `/login/codigo?next=${encodeURIComponent(next)}` : next);
  return result;
}

export async function loginCodeAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const meta = await requestMeta();
  const result = await runAction(async () => {
    const { token, expiresAt } = await completeLogin({
      challenge: await getChallenge(),
      code: str(form, "code"),
      ip: meta.ip,
      userAgent: meta.userAgent,
    });
    await clearChallengeCookie();
    await setSessionCookie(token, expiresAt);
  });
  if (result.status === "ok") redirect(safeNextPath(str(form, "next")));
  return result;
}
