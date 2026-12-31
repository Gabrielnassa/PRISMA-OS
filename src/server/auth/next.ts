import "server-only";
import { cache } from "react";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { env } from "../env";
import { CHALLENGE_COOKIE, resolveSession, SESSION_COOKIE } from "./service";
import type { AuthContext } from "./types";

/** Sessão da requisição atual (memoizada por requisição). */
export const getAuth = cache(async (): Promise<AuthContext | null> => {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  return resolveSession(token);
});

/**
 * Exige sessão. Quem está com senha temporária só pode trocá-la ou sair
 * (`allowPasswordChange` é usado apenas por essas duas ações).
 */
export async function requireAuth(opts: { allowPasswordChange?: boolean } = {}): Promise<AuthContext> {
  const auth = await getAuth();
  if (!auth) redirect("/login");
  if (auth.mustChangePassword && !opts.allowPasswordChange) redirect("/trocar-senha");
  return auth;
}

/**
 * IP do cliente para limite de tentativas e auditoria. Cabeçalhos de proxy só
 * são aceitos com TRUST_PROXY=true; nesse caso vale a entrada mais à direita de
 * X-Forwarded-For (a adicionada pelo proxy confiável), nunca a enviada pelo cliente.
 */
export function clientIpFrom(h: Pick<Headers, "get">, trustProxy: boolean): string | null {
  if (!trustProxy) return null;
  const xff = h.get("x-forwarded-for");
  const last = xff
    ?.split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .pop();
  const ip = last || h.get("x-real-ip")?.trim() || null;
  return ip && /^[0-9a-fA-F:.]{2,45}$/.test(ip) ? ip : null;
}

export async function requestMeta(): Promise<{ ip: string | null; userAgent: string | null }> {
  const h = await headers();
  return { ip: clientIpFrom(h, env().TRUST_PROXY), userAgent: h.get("user-agent") };
}

async function setCookie(name: string, value: string, expires: Date): Promise<void> {
  const { APP_URL, NODE_ENV } = env();
  (await cookies()).set(name, value, {
    httpOnly: true,
    // Segue o endereço público: https exige cookie seguro; http://localhost (instalação local) não.
    secure: APP_URL ? APP_URL.startsWith("https://") : NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    expires,
  });
}

export const setSessionCookie = (token: string, expiresAt: Date) => setCookie(SESSION_COOKIE, token, expiresAt);
export const setChallengeCookie = (token: string, expiresAt: Date) => setCookie(CHALLENGE_COOKIE, token, expiresAt);
export const getChallenge = async () => (await cookies()).get(CHALLENGE_COOKIE)?.value;

export async function clearChallengeCookie(): Promise<void> {
  (await cookies()).delete(CHALLENGE_COOKIE);
}

export async function clearSessionCookie(): Promise<void> {
  (await cookies()).delete(SESSION_COOKIE);
}
