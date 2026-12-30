import { NextResponse } from "next/server";
import { getAuth } from "@/server/auth/next";
import { toUserMessage } from "@/server/errors";
import { startAdsLogin } from "@/server/services/ads-connections";

/** Leva ao login do Facebook que libera a leitura das campanhas (conexão da agência, não de um cliente). */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const auth = await getAuth();
  if (!auth || auth.mustChangePassword) return NextResponse.redirect(new URL("/login", url), 303);
  try {
    return NextResponse.redirect(await startAdsLogin(auth, { write: url.searchParams.get("mudancas") === "1" }), 303);
  } catch (err) {
    return NextResponse.redirect(new URL(`/integracoes?erro=${encodeURIComponent(toUserMessage(err))}`, url), 303);
  }
}
