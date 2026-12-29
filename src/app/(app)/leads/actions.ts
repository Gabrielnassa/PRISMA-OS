"use server";

import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { requireAuth } from "@/server/auth/next";
import { runAction, str, type ActionState } from "@/server/actions";
import { ValidationError } from "@/server/errors";
import { parseDecimal } from "@/lib/decimal";
import { isLeadStage, STAGE_LABELS, type LeadStage } from "@/lib/leads/stages";
import type { LeadSource } from "@/lib/leads/sources";
import { anonymizeLead, changeLeadStage, createLead, deleteLead, updateLead } from "@/server/services/leads";
import { importLeads, previewLeadImport, type ImportPreview } from "@/server/services/lead-csv";
import {
  createLandingPage,
  deleteLandingPage,
  rotateIntakeToken,
  updateLandingPage,
  type IntakeUrls,
} from "@/server/services/landing-pages";

function money(form: FormData, key: string): number | null {
  const raw = str(form, key).trim();
  if (!raw) return null;
  const v = parseDecimal(raw);
  if (v === null) throw new ValidationError("Valor inválido. Ex.: 1.500,00.", { [key]: "Valor inválido." });
  return v;
}

const leadFields = (form: FormData) => ({
  name: str(form, "name"),
  email: str(form, "email"),
  phone: str(form, "phone"),
  source: str(form, "source") as LeadSource,
  campaign: str(form, "campaign"),
  value: money(form, "value"),
  ownerId: str(form, "ownerId") || null,
  notes: str(form, "notes"),
});

export async function createLeadAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const auth = await requireAuth();
  return runAction(async () => {
    const { id } = await createLead(auth, {
      ...leadFields(form),
      clientId: str(form, "clientId"),
      stage: str(form, "stage") as LeadStage,
      consentText: str(form, "consentText"),
    });
    redirect(`/leads/${id}?novo=1`);
  });
}

export async function updateLeadAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const auth = await requireAuth();
  return runAction(async () => {
    await updateLead(auth, str(form, "leadId"), leadFields(form));
    refresh();
    return { message: "Lead atualizado." };
  });
}

export async function moveLeadAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const auth = await requireAuth();
  return runAction(async () => {
    const stage = str(form, "stage");
    await changeLeadStage(auth, str(form, "leadId"), {
      stage: stage as LeadStage,
      lostReason: str(form, "lostReason"),
    });
    refresh();
    return { message: isLeadStage(stage) ? `Movido para ${STAGE_LABELS[stage]}.` : undefined };
  });
}

export async function anonymizeLeadAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const auth = await requireAuth();
  return runAction(async () => {
    await anonymizeLead(auth, str(form, "leadId"));
    refresh();
    return { message: "Dados pessoais apagados." };
  });
}

export async function deleteLeadAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const auth = await requireAuth();
  return runAction(async () => {
    await deleteLead(auth, str(form, "leadId"));
    redirect("/leads?excluido=1");
  });
}

/** Um formulário, dois botões: conferir (sem gravar) e importar as linhas sem erro. */
export async function importLeadsAction(
  _prev: ActionState<ImportPreview>,
  form: FormData,
): Promise<ActionState<ImportPreview>> {
  const auth = await requireAuth();
  return runAction(async () => {
    const clientId = str(form, "clientId");
    const file = form.get("file");
    if (!(file instanceof File) || file.size === 0) throw new ValidationError("Escolha um arquivo CSV.");
    if (file.size > 1_500_000) throw new ValidationError("O arquivo passa de 1,5 MB. Divida em partes menores.");
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (str(form, "op") !== "import") return { data: await previewLeadImport(auth, clientId, bytes) };
    const r = await importLeads(auth, clientId, bytes);
    redirect(`/leads?cliente=${encodeURIComponent(clientId)}&importados=${r.imported}`);
  });
}

const pageFields = (form: FormData) => ({
  name: str(form, "name"),
  url: str(form, "url"),
  goal: str(form, "goal"),
  ctaText: str(form, "ctaText"),
  consentText: str(form, "consentText"),
});

export async function createPageAction(
  _prev: ActionState<IntakeUrls & { id: string }>,
  form: FormData,
): Promise<ActionState<IntakeUrls & { id: string }>> {
  const auth = await requireAuth();
  return runAction(async () => ({
    data: await createLandingPage(auth, str(form, "clientId"), pageFields(form)),
  }));
}

export async function updatePageAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const auth = await requireAuth();
  return runAction(async () => {
    await updateLandingPage(auth, str(form, "pageId"), {
      ...pageFields(form),
      active: str(form, "active") !== "false",
    });
    refresh();
    return { message: "Página atualizada." };
  });
}

export async function rotateTokenAction(
  _prev: ActionState<IntakeUrls>,
  form: FormData,
): Promise<ActionState<IntakeUrls>> {
  const auth = await requireAuth();
  return runAction(async () => {
    const data = await rotateIntakeToken(auth, str(form, "pageId"));
    refresh();
    return { data, message: "Endereço trocado. O anterior parou de funcionar." };
  });
}

export async function deletePageAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const auth = await requireAuth();
  return runAction(async () => {
    await deleteLandingPage(auth, str(form, "pageId"));
    redirect("/leads/paginas?excluida=1");
  });
}
