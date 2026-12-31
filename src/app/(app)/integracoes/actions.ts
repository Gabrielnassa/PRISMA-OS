"use server";

import { requireAuth } from "@/server/auth/next";
import { refresh } from "next/cache";
import { bool, runAction, str, type ActionState } from "@/server/actions";
import {
  APP_PROVIDERS,
  APP_PROVIDER_INFO,
  removeAppCredentials,
  saveAppCredentials,
  type AppProvider,
} from "@/server/services/integration-apps";
import { removeSmtp, saveSmtp, testSmtp } from "@/server/services/email";
import { connectSystemUser, disconnectAds, refreshAdAccounts } from "@/server/services/ads-connections";
import { createWebhook, deleteWebhook, testWebhook } from "@/server/services/webhooks";
import { removeAiKey, saveAiKey, saveAiRoute, testAiKey } from "@/server/services/ai-settings";
import { IntegrationError, ValidationError } from "@/server/errors";
import { isAdPlatform } from "@/lib/ads/platforms";
import { AI_INFO, isAiId, type AiId } from "@/lib/ai-catalog";

// ---------------------------------------------------------------------------
// IAs: chaves, teste e qual IA faz o quê
// ---------------------------------------------------------------------------

const nameOf = (id: string) => (isAiId(id) ? AI_INFO[id].name : "IA");

export async function saveAiKeyAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const auth = await requireAuth();
  return runAction(async () => {
    const id = str(form, "ai");
    const key = str(form, "key");
    await saveAiKey(auth, id, { key, model: str(form, "model") });
    refresh();
    return { message: key ? `Chave do ${nameOf(id)} salva. Use Testar para conferir.` : "Modelo padrão salvo." };
  });
}

export async function removeAiKeyAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const auth = await requireAuth();
  return runAction(async () => {
    const id = str(form, "ai");
    await removeAiKey(auth, id);
    refresh();
    return { message: `Chave do ${nameOf(id)} removida.` };
  });
}

/** Chamada mínima real à IA para confirmar a chave (custo de poucos tokens). */
export async function testAiKeyAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const auth = await requireAuth();
  return runAction(async () => {
    const r = await testAiKey(auth, str(form, "ai"));
    // A mensagem do provedor já é segura (traduzida no provedor) e é o diagnóstico que a administração precisa.
    if (!r.ok) throw new IntegrationError(r.detail, false);
    return {
      message: `${r.detail}${r.usage ? ` Consumo do teste: ${r.usage.inputTokens + r.usage.cacheReadTokens + r.usage.cacheWriteTokens} tokens de entrada, ${r.usage.outputTokens} de saída.` : ""}`,
    };
  });
}

/** "gemini:modelo" ou "gemini:" (modelo padrão). */
function parseRef(value: string): { id: AiId; model: string | null } {
  const [id = "", ...model] = value.split(":");
  if (!isAiId(id)) throw new ValidationError("IA desconhecida.");
  return { id, model: model.join(":") || null };
}

export async function saveAiRouteAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const auth = await requireAuth();
  return runAction(async () => {
    const primary = str(form, "primary");
    const fallback = str(form, "fallback");
    await saveAiRoute(
      auth,
      str(form, "task"),
      primary ? { primary: parseRef(primary), fallback: fallback ? parseRef(fallback) : null } : null,
    );
    refresh();
    return { message: primary ? "Escolha salva." : "Tarefa no automático." };
  });
}

// ---------------------------------------------------------------------------
// Chaves dos apps, e-mail e webhooks
// ---------------------------------------------------------------------------

export async function saveAppAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const auth = await requireAuth();
  return runAction(async () => {
    const provider = str(form, "provider") as AppProvider;
    if (!APP_PROVIDERS.includes(provider)) throw new IntegrationError("Plataforma desconhecida.", false);
    await saveAppCredentials(auth, provider, { publicId: str(form, "publicId"), secret: str(form, "secret") });
    refresh();
    return { message: `Chaves da ${APP_PROVIDER_INFO[provider].label} salvas.` };
  });
}

export async function removeAppAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const auth = await requireAuth();
  return runAction(async () => {
    const provider = str(form, "provider") as AppProvider;
    if (!APP_PROVIDERS.includes(provider)) throw new IntegrationError("Plataforma desconhecida.", false);
    await removeAppCredentials(auth, provider);
    refresh();
    return { message: "Chaves removidas." };
  });
}

export async function saveSmtpAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const auth = await requireAuth();
  return runAction(async () => {
    await saveSmtp(auth, {
      host: str(form, "host"),
      port: str(form, "port"),
      secure: bool(form, "secure"),
      user: str(form, "user"),
      from: str(form, "from"),
      password: str(form, "password"),
    });
    refresh();
    return { message: "E-mail configurado. Use “Enviar teste” para conferir." };
  });
}

export async function testSmtpAction(_prev: ActionState, _form: FormData): Promise<ActionState> {
  const auth = await requireAuth();
  return runAction(async () => {
    await testSmtp(auth);
    return { message: `E-mail de teste enviado para ${auth.email}.` };
  });
}

export async function removeSmtpAction(_prev: ActionState, _form: FormData): Promise<ActionState> {
  const auth = await requireAuth();
  return runAction(async () => {
    await removeSmtp(auth);
    refresh();
    return { message: "E-mail desligado." };
  });
}

export async function createWebhookAction(
  _prev: ActionState<{ secret: string }>,
  form: FormData,
): Promise<ActionState<{ secret: string }>> {
  const auth = await requireAuth();
  return runAction(async () => {
    const r = await createWebhook(auth, { url: str(form, "url"), events: form.getAll("events").map(String) });
    refresh();
    return { message: "Webhook criado.", data: { secret: r.secret } };
  });
}

export async function webhookOpAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const auth = await requireAuth();
  return runAction(async () => {
    const id = str(form, "id");
    if (str(form, "op") === "delete") {
      await deleteWebhook(auth, id);
      refresh();
      return { message: "Webhook removido." };
    }
    await testWebhook(auth, id);
    refresh();
    return { message: "Teste enviado. O resultado aparece aqui em alguns segundos." };
  });
}

// ---------------------------------------------------------------------------
// Campanhas da Meta
// ---------------------------------------------------------------------------

export async function connectSystemUserAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const auth = await requireAuth();
  return runAction(async () => {
    const r = await connectSystemUser(auth, str(form, "token"));
    refresh();
    return r;
  });
}

export async function adsConnectionOpAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const auth = await requireAuth();
  return runAction(async () => {
    if (str(form, "op") === "disconnect") {
      await disconnectAds(auth, str(form, "id"));
      refresh();
      return { message: "Conexão removida." };
    }
    const platform = str(form, "platform");
    if (!isAdPlatform(platform)) throw new IntegrationError("Plataforma desconhecida.", false);
    const r = await refreshAdAccounts(auth, platform);
    refresh();
    return r;
  });
}
