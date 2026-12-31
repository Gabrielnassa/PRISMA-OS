"use server";

import { cookies } from "next/headers";
import { refresh } from "next/cache";
import { runAction, str, type ActionState } from "@/server/actions";
import { requestMeta } from "@/server/auth/next";
import { randomToken } from "@/server/crypto/secrets";
import { env } from "@/server/env";
import { answerNps } from "@/server/services/nps";
import { NPS_COOKIE } from "./cookie";

/** Resposta pública (sem login; o token do link é a autorização). O cookie só evita resposta repetida no navegador. */
export async function answerNpsAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const jar = await cookies();
    const saved = jar.get(NPS_COOKIE)?.value;
    const id = saved && /^[A-Za-z0-9_-]{32}$/.test(saved) ? saved : randomToken(24);
    const raw = str(form, "score");
    const { ip } = await requestMeta();
    await answerNps(
      str(form, "token"),
      { score: /^\d{1,2}$/.test(raw) ? Number(raw) : null, comment: str(form, "comment") },
      { id, ip },
    );
    const { APP_URL, NODE_ENV } = env();
    jar.set(NPS_COOKIE, id, {
      httpOnly: true,
      secure: APP_URL ? APP_URL.startsWith("https://") : NODE_ENV === "production",
      sameSite: "lax",
      path: "/nps",
      maxAge: 180 * 86_400,
    });
    refresh();
  });
}
