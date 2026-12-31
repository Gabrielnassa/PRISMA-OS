import { IntegrationError } from "../errors";
import { form, readJson, socialFetch } from "./social/http";

/** Login do Google (OAuth 2.0 com PKCE), usado pelo YouTube, pelo Google Ads e pelo Search Console. */

export interface GoogleTokens {
  accessToken: string;
  refreshToken: string | null;
  expiresIn: number;
  scopes: string[];
}

export function googleAuthUrl(o: {
  clientId: string;
  redirectUri: string;
  state: string;
  codeChallenge: string;
  scopes: string[];
}): string {
  const p = new URLSearchParams({
    client_id: o.clientId,
    redirect_uri: o.redirectUri,
    response_type: "code",
    scope: o.scopes.join(" "),
    access_type: "offline",
    prompt: "consent",
    include_granted_scopes: "true",
    state: o.state,
    code_challenge: o.codeChallenge,
    code_challenge_method: "S256",
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${p}`;
}

type AppKeys = { clientId: string; clientSecret: string };

/** `reconnect`: a frase que diz qual conexão caiu e onde refazer. */
async function tokenRequest(params: Record<string, string>, reconnect: string): Promise<GoogleTokens> {
  const res = await socialFetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: form(params),
    network: "o Google",
  });
  const r = await readJson<{
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
    scope?: string;
    error?: string;
    error_description?: string;
  }>(res);
  if (!res.ok || !r.access_token) {
    if (r.error === "invalid_client" || r.error === "unauthorized_client")
      throw new IntegrationError(
        "O Google recusou as chaves do app. Confira o ID do cliente OAuth e a chave secreta em Integrações.",
        false,
        { providerCode: "app_keys" },
      );
    const detail = r.error_description ? ` Mensagem do Google: ${r.error_description.slice(0, 300)}` : "";
    if (res.status === 400 || res.status === 401)
      throw new IntegrationError(`${reconnect}${detail}`, false, { providerCode: "token_invalid" });
    throw new IntegrationError(`O Google não respondeu ao login (HTTP ${res.status}).${detail}`, res.status >= 500, {
      providerCode: "google_error",
    });
  }
  return {
    accessToken: r.access_token,
    refreshToken: r.refresh_token ?? null,
    expiresIn: r.expires_in ?? 3600,
    scopes: (r.scope ?? "").split(" ").filter(Boolean),
  };
}

export function exchangeGoogleCode(
  o: AppKeys & { code: string; redirectUri: string; codeVerifier: string },
  reconnect: string,
): Promise<GoogleTokens> {
  return tokenRequest(
    {
      client_id: o.clientId,
      client_secret: o.clientSecret,
      code: o.code,
      grant_type: "authorization_code",
      redirect_uri: o.redirectUri,
      code_verifier: o.codeVerifier,
    },
    reconnect,
  );
}

export function refreshGoogle(o: AppKeys & { refreshToken: string }, reconnect: string): Promise<GoogleTokens> {
  return tokenRequest(
    {
      client_id: o.clientId,
      client_secret: o.clientSecret,
      grant_type: "refresh_token",
      refresh_token: o.refreshToken,
    },
    reconnect,
  );
}

/** Conta Google que entrou (o login pede openid e email). */
export async function googleIdentity(accessToken: string): Promise<{ id: string; name: string }> {
  const res = await socialFetch("https://openidconnect.googleapis.com/v1/userinfo", {
    headers: { Authorization: `Bearer ${accessToken}` },
    network: "o Google",
  });
  const r = await readJson<{ sub?: string; email?: string; name?: string }>(res);
  if (!res.ok || !r.sub)
    throw new IntegrationError("O Google não informou qual conta entrou. Conecte de novo.", res.status >= 500, {
      providerCode: "google_error",
    });
  return { id: r.sub, name: r.email ?? r.name ?? r.sub };
}
