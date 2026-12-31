"use server";

import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { requireAuth } from "@/server/auth/next";
import { runAction, str, type ActionState } from "@/server/actions";
import { linkSite, requestSeoSync, unlinkSite } from "@/server/services/seo";
import { disconnectSeo, refreshSeoSites } from "@/server/services/seo-connections";

export async function linkSiteAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const auth = await requireAuth();
  return runAction(async () => {
    await linkSite(auth, str(form, "clientId"), str(form, "siteUrl"));
    refresh();
    return { message: "Site ligado. A leitura já começou." };
  });
}

export async function syncSiteAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const auth = await requireAuth();
  return runAction(async () => {
    await requestSeoSync(auth, str(form, "siteId"));
    refresh();
    return { message: "Leitura pedida. Os números aparecem em instantes." };
  });
}

export async function unlinkSiteAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const auth = await requireAuth();
  return runAction(async () => {
    await unlinkSite(auth, str(form, "siteId"));
    redirect("/seo");
  });
}

export async function seoConnectionOpAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const auth = await requireAuth();
  return runAction(async () => {
    if (str(form, "op") === "refresh") {
      const r = await refreshSeoSites(auth);
      refresh();
      return r;
    }
    await disconnectSeo(auth, str(form, "id"));
    refresh();
    return { message: "Conexão removida." };
  });
}
