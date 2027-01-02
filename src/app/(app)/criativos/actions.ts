"use server";

import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { requireAuth } from "@/server/auth/next";
import { bool, runAction, str, type ActionState } from "@/server/actions";
import type { CreativeStatus, Ratio } from "@/lib/creatives";
import { decideAdLaunch, requestAdLaunch } from "@/server/services/ads-launches";
import {
  attachCreativeImage,
  detachCreativeImage,
  createCreatives,
  decideCreative,
  requestCreativeMedia,
  updateCreative,
  writeCreative,
} from "@/server/services/creatives";

export async function createCreativesAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const auth = await requireAuth();
  let first = "";
  const result: ActionState = await runAction<undefined>(async () => {
    const { ids } = await createCreatives(auth, {
      clientId: str(form, "clientId"),
      campaignId: str(form, "campaignId") || null,
      request: str(form, "request"),
      count: str(form, "count"),
    });
    first = ids[0]!;
  });
  if (first) redirect(`/criativos/${first}`);
  return result;
}

export async function writeCreativeAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const auth = await requireAuth();
  let id = "";
  const result: ActionState = await runAction<undefined>(async () => {
    const r = await writeCreative(auth, {
      clientId: str(form, "clientId"),
      campaignId: str(form, "campaignId") || null,
      angle: str(form, "angle"),
      headline: str(form, "headline"),
      primaryText: str(form, "primaryText"),
      description: str(form, "description"),
      visual: str(form, "visual"),
    });
    id = r.id;
  });
  if (id) redirect(`/criativos/${id}`);
  return result;
}

export async function attachImageAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const auth = await requireAuth();
  return runAction(async () => {
    await attachCreativeImage(auth, str(form, "id"), str(form, "assetId"));
    refresh();
    return { message: "Imagem incluída no criativo." };
  });
}

export async function detachImageAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const auth = await requireAuth();
  return runAction(async () => {
    await detachCreativeImage(auth, str(form, "id"), str(form, "mediaId"));
    refresh();
    return { message: "Imagem retirada do criativo." };
  });
}

export async function updateCreativeAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const auth = await requireAuth();
  return runAction(async () => {
    await updateCreative(auth, str(form, "id"), {
      headline: str(form, "headline"),
      primaryText: str(form, "primaryText"),
      description: str(form, "description"),
      visual: str(form, "visual"),
      motion: str(form, "motion"),
    });
    refresh();
    return { message: "Criativo salvo." };
  });
}

const DECIDED: Record<CreativeStatus, string> = {
  approved: "Criativo aprovado.",
  discarded: "Criativo descartado.",
  draft: "Criativo reaberto.",
};

export async function decideCreativeAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const auth = await requireAuth();
  return runAction(async () => {
    const status = str(form, "status") as CreativeStatus;
    await decideCreative(auth, str(form, "id"), status);
    refresh();
    return { message: DECIDED[status] };
  });
}

export async function requestMediaAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const auth = await requireAuth();
  return runAction(async () => {
    const video = str(form, "kind") === "video";
    await requestCreativeMedia(
      auth,
      str(form, "id"),
      video
        ? { kind: "video", sourceId: str(form, "sourceId"), seconds: str(form, "seconds") }
        : {
            kind: "image",
            ratio: str(form, "ratio") as Ratio,
            model: str(form, "model"),
            referenceIds: form.getAll("referenceIds").map(String),
          },
    );
    refresh();
    return { message: video ? "Vídeo pedido. Leva alguns minutos." : "Imagem pedida. Leva cerca de um minuto." };
  });
}

export async function requestAdLaunchAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const auth = await requireAuth();
  return runAction(async () => {
    const { message } = await requestAdLaunch(
      auth,
      {
        creativeId: str(form, "creativeId"),
        modelId: str(form, "modelId"),
        assetId: str(form, "assetId"),
        name: str(form, "name"),
        link: str(form, "link"),
        rightsConfirmed: bool(form, "rightsConfirmed"),
      },
      { apply: str(form, "op") === "apply" },
    );
    refresh();
    return { message };
  });
}

export async function adLaunchOpAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const auth = await requireAuth();
  return runAction(async () => {
    const op = str(form, "op");
    try {
      return await decideAdLaunch(auth, str(form, "id"), op === "approve" || op === "retry" ? op : "reject");
    } finally {
      refresh();
    }
  });
}
