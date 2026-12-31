"use server";

import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { requireAuth } from "@/server/auth/next";
import { runAction, str, type ActionState } from "@/server/actions";
import { ValidationError } from "@/server/errors";
import { parseDecimal } from "@/lib/decimal";
import { PARTNER_STAGE_LABELS, type Channel, type PartnerKind, type PartnerStage } from "@/lib/partners";
import { setPeopleShown } from "@/server/services/appearances";
import {
  addAuthorization,
  addDelivery,
  closeAuthorization,
  createPartner,
  deletePartner,
  movePartner,
  removeDelivery,
  updatePartner,
  type PartnerInput,
} from "@/server/services/partners";

function number(form: FormData, key: string, example: string): number | null {
  const raw = str(form, key).trim();
  if (!raw) return null;
  const v = parseDecimal(raw);
  if (v === null) throw new ValidationError(`Número inválido. Ex.: ${example}.`, { [key]: "Número inválido." });
  return v;
}

const fields = (form: FormData): PartnerInput => ({
  kind: str(form, "kind") as PartnerKind,
  name: str(form, "name"),
  handle: str(form, "handle"),
  profileUrl: str(form, "profileUrl"),
  audience: number(form, "audience", "25.000"),
  topic: str(form, "topic"),
  email: str(form, "email"),
  phone: str(form, "phone"),
  fee: number(form, "fee", "1.500,00"),
  nextStep: str(form, "nextStep"),
  nextStepOn: str(form, "nextStepOn"),
  notes: str(form, "notes"),
});

export async function createPartnerAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const auth = await requireAuth();
  return runAction(async () => {
    const { id } = await createPartner(auth, str(form, "clientId"), fields(form));
    redirect(`/parcerias/${id}`);
  });
}

export async function updatePartnerAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const auth = await requireAuth();
  return runAction(async () => {
    await updatePartner(auth, str(form, "partnerId"), fields(form));
    refresh();
    return { message: "Parceria atualizada." };
  });
}

export async function movePartnerAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const auth = await requireAuth();
  return runAction(async () => {
    const stage = str(form, "stage") as PartnerStage;
    await movePartner(auth, str(form, "partnerId"), stage);
    refresh();
    return { message: `Movida para ${PARTNER_STAGE_LABELS[stage]}.` };
  });
}

export async function deletePartnerAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const auth = await requireAuth();
  return runAction(async () => {
    await deletePartner(auth, str(form, "partnerId"));
    redirect("/parcerias?excluida=1");
  });
}

export async function addAuthorizationAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const auth = await requireAuth();
  return runAction(async () => {
    await addAuthorization(auth, str(form, "partnerId"), {
      subject: str(form, "subject"),
      channels: form.getAll("channels").map(String) as Channel[],
      startsOn: str(form, "startsOn"),
      endsOn: str(form, "endsOn"),
      proofMediaId: str(form, "proofMediaId"),
      proofNote: str(form, "proofNote"),
    });
    refresh();
    return { message: "Autorização registrada." };
  });
}

export async function closeAuthorizationAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const auth = await requireAuth();
  return runAction(async () => {
    await closeAuthorization(auth, str(form, "authorizationId"), str(form, "reason") as "retirado" | "revogada");
    refresh();
    return { message: "Autorização encerrada." };
  });
}

export async function addDeliveryAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const auth = await requireAuth();
  return runAction(async () => {
    await addDelivery(auth, str(form, "partnerId"), {
      title: str(form, "title"),
      url: str(form, "url"),
      deliveredOn: str(form, "deliveredOn"),
    });
    refresh();
    return { message: "Entrega registrada." };
  });
}

export async function removeDeliveryAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const auth = await requireAuth();
  return runAction(async () => {
    await removeDelivery(auth, str(form, "deliveryId"));
    refresh();
    return { message: "Entrega removida." };
  });
}

export async function setPeopleAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const auth = await requireAuth();
  return runAction(async () => {
    const contentId = str(form, "contentId");
    await setPeopleShown(
      auth,
      contentId ? { contentId } : { mediaAssetId: str(form, "mediaAssetId") },
      form.getAll("partnerIds").map(String),
    );
    refresh();
    return { message: "Quem aparece foi atualizado." };
  });
}
