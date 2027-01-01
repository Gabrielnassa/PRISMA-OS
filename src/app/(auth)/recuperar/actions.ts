"use server";

import { after } from "next/server";
import { redirect } from "next/navigation";
import { requestMeta } from "@/server/auth/next";
import {
  checkResetLimits,
  finishPasswordReset,
  recoverWithServerCode,
  sendPasswordReset,
} from "@/server/auth/recovery";
import { bool, runAction, str, type ActionState } from "@/server/actions";

export async function requestResetAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const { ip } = await requestMeta();
  const email = str(form, "email");
  return runAction(async () => {
    await checkResetLimits(email, ip);
    // Depois da resposta: nem o texto nem o tempo dizem se o e-mail tem conta.
    after(async () => {
      try {
        await sendPasswordReset(email);
      } catch (err) {
        console.warn(JSON.stringify({ level: "warn", msg: "auth.reset_email_failed", error: (err as Error).message }));
      }
    });
    return {
      message:
        "Se este e-mail tem conta e a agência configurou o envio, o link chega em alguns minutos. Olhe também o spam.",
    };
  });
}

export async function finishResetAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const { ip } = await requestMeta();
  const result = await runAction<undefined>(() =>
    finishPasswordReset(
      str(form, "token"),
      { password: str(form, "password"), passwordAgain: str(form, "passwordAgain") },
      ip,
    ),
  );
  if (result.status === "ok") redirect("/login?senha=nova");
  return result;
}

export async function serverCodeAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const { ip } = await requestMeta();
  const result = await runAction<undefined>(() =>
    recoverWithServerCode(
      {
        email: str(form, "email"),
        code: str(form, "code"),
        password: str(form, "password"),
        passwordAgain: str(form, "passwordAgain"),
        clearTwoFactor: bool(form, "clearTwoFactor"),
      },
      ip,
    ),
  );
  if (result.status === "ok") redirect("/login?senha=nova");
  return result;
}
