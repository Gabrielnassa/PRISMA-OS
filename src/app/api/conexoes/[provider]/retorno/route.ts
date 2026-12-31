import { NextResponse } from "next/server";
import { getAuth } from "@/server/auth/next";
import { AppError, toUserMessage } from "@/server/errors";
import { ADS_STATE_PREFIX, finishAdsLogin } from "@/server/services/ads-connections";
import { APP_PROVIDERS, type SocialAppProvider } from "@/server/services/integration-apps";
import { finishConnection } from "@/server/services/social-accounts";

/**
 * Volta do login da plataforma: guarda a conta e leva para a aba Redes do
 * cliente. O login de campanhas usa o mesmo endereço (já cadastrado no app da
 * Meta ou do Google) e se distingue pelo começo do pedido; o app do TikTok
 * for Business só tem o de campanhas.
 */
export async function GET(request: Request, { params }: { params: Promise<{ provider: string }> }) {
  const { provider } = await params;
  const url = new URL(request.url);
  const auth = await getAuth();
  if (!auth || auth.mustChangePassword) return NextResponse.redirect(new URL("/login", url), 303);
  if (!(APP_PROVIDERS as readonly string[]).includes(provider))
    return NextResponse.redirect(new URL("/clientes", url), 303);
  const input = {
    // O TikTok for Business devolve o código em auth_code.
    code: url.searchParams.get("code") ?? url.searchParams.get("auth_code"),
    state: url.searchParams.get("state"),
    error: url.searchParams.get("error") ?? url.searchParams.get("error_code"),
  };
  const ads = provider === "tiktok_ads" || (provider !== "tiktok" && input.state?.startsWith(ADS_STATE_PREFIX));
  try {
    if (ads) {
      const { message } = await finishAdsLogin(auth, input);
      return NextResponse.redirect(new URL(`/integracoes?ok=${encodeURIComponent(message)}`, url), 303);
    }
    const r = await finishConnection(auth, provider as SocialAppProvider, input);
    const target =
      r.kind === "choose"
        ? `/clientes/${r.clientId}?aba=redes&escolher=${r.stateId}`
        : `/clientes/${r.clientId}?aba=redes&ok=${encodeURIComponent(r.message)}`;
    return NextResponse.redirect(new URL(target, url), 303);
  } catch (err) {
    if (!(err instanceof AppError))
      console.error(
        JSON.stringify({ level: "error", msg: "oauth.callback_failed", provider, error: (err as Error).message }),
      );
    return NextResponse.redirect(
      new URL(`${ads ? "/integracoes" : "/clientes"}?erro=${encodeURIComponent(toUserMessage(err))}`, url),
      303,
    );
  }
}
