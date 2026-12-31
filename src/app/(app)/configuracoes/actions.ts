"use server";

import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { requireAuth } from "@/server/auth/next";
import { bool, runAction, str, type ActionState } from "@/server/actions";
import { updateOrganization } from "@/server/services/organizations";
import { changeOwnEmail, changeOwnPassword } from "@/server/services/users";
import { ValidationError } from "@/server/errors";
import { renderSVG } from "uqr";
import { beginTwoFactor, confirmTwoFactor, disableTwoFactor, renewRecoveryCodes } from "@/server/auth/two-factor";

export async function orgSettingsAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const auth = await requireAuth();
  return runAction(async () => {
    await updateOrganization(auth, {
      name: str(form, "name"),
      globalContext: str(form, "globalContext"),
      requireDistinctApprover: bool(form, "requireDistinctApprover"),
    });
    refresh();
    return { message: "Configurações salvas." };
  });
}

export async function passwordAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const auth = await requireAuth({ allowPasswordChange: true });
  const result = await runAction<undefined>(async () => {
    if (str(form, "next") !== str(form, "confirm"))
      throw new ValidationError("A confirmação não confere com a nova senha.");
    await changeOwnPassword(auth, { current: str(form, "current"), next: str(form, "next") });
    return { message: "Senha alterada. Outras sessões foram encerradas." };
  });
  if (result.status === "ok" && str(form, "redirectTo") === "/") redirect("/");
  if (result.status === "ok") refresh();
  return result;
}

export async function emailAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const auth = await requireAuth();
  const result = await runAction<undefined>(async () => {
    const email = await changeOwnEmail(auth, { email: str(form, "email"), password: str(form, "password") });
    return { message: `Login trocado. No próximo acesso, entre com ${email}.` };
  });
  if (result.status === "ok") refresh();
  return result;
}

export type TwoFactorSetup = { secret: string; qr: string };

export async function beginTwoFactorAction(
  _prev: ActionState<TwoFactorSetup>,
  form: FormData,
): Promise<ActionState<TwoFactorSetup>> {
  const auth = await requireAuth();
  return runAction(async () => {
    const { secret, uri } = await beginTwoFactor(auth, str(form, "password"));
    const svg = renderSVG(uri, { border: 2 });
    return { data: { secret, qr: `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}` } };
  });
}

export async function confirmTwoFactorAction(
  _prev: ActionState<string[]>,
  form: FormData,
): Promise<ActionState<string[]>> {
  const auth = await requireAuth();
  return runAction(async () => ({
    message: "Duas etapas ligadas. As outras sessões foram encerradas.",
    data: await confirmTwoFactor(auth, str(form, "code")),
  }));
}

export async function manageTwoFactorAction(
  _prev: ActionState<string[]>,
  form: FormData,
): Promise<ActionState<string[]>> {
  const auth = await requireAuth();
  const input = { password: str(form, "password"), code: str(form, "code") };
  return runAction(async () => {
    if (str(form, "intent") === "renovar")
      return {
        message: "Códigos trocados. Os antigos não funcionam mais.",
        data: await renewRecoveryCodes(auth, input),
      };
    await disableTwoFactor(auth, input);
    refresh();
    return { message: "Duas etapas desligadas." };
  });
}
