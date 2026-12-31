import { NextResponse } from "next/server";
import { getAuth } from "@/server/auth/next";
import { toUserMessage } from "@/server/errors";
import { startSeoLogin } from "@/server/services/seo-connections";

/** Leva ao login do Google que libera a leitura do Search Console (conexão da agência). */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const auth = await getAuth();
  if (!auth || auth.mustChangePassword) return NextResponse.redirect(new URL("/login", url), 303);
  try {
    return NextResponse.redirect(await startSeoLogin(auth), 303);
  } catch (err) {
    return NextResponse.redirect(new URL(`/integracoes?erro=${encodeURIComponent(toUserMessage(err))}`, url), 303);
  }
}
