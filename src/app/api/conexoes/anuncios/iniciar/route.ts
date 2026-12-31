import { NextResponse } from "next/server";
import { getAuth } from "@/server/auth/next";
import { isAdPlatform } from "@/lib/ads/platforms";
import { NotFoundError, toUserMessage } from "@/server/errors";
import { startAdsLogin } from "@/server/services/ads-connections";

/** Leva ao login da plataforma que libera a leitura das campanhas (conexão da agência, não de um cliente). */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const auth = await getAuth();
  if (!auth || auth.mustChangePassword) return NextResponse.redirect(new URL("/login", url), 303);
  const platform = url.searchParams.get("plataforma") ?? "meta";
  try {
    if (!isAdPlatform(platform)) throw new NotFoundError("Plataforma desconhecida.");
    const write = platform === "meta" && url.searchParams.get("mudancas") === "1";
    return NextResponse.redirect(await startAdsLogin(auth, { platform, write }), 303);
  } catch (err) {
    return NextResponse.redirect(new URL(`/integracoes?erro=${encodeURIComponent(toUserMessage(err))}`, url), 303);
  }
}
