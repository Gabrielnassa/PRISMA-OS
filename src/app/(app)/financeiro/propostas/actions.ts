"use server";

import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { requireAuth } from "@/server/auth/next";
import { runAction, str, type ActionState } from "@/server/actions";
import {
  contractFromProposal,
  deleteProposal,
  reopenProposal,
  saveProposal,
  sendProposal,
} from "@/server/services/proposals";

export async function saveProposalAction(
  _prev: ActionState<{ id: string }>,
  form: FormData,
): Promise<ActionState<{ id: string }>> {
  const auth = await requireAuth();
  const id = str(form, "id") || null;
  const list = (k: string) => form.getAll(k).map(String);
  const amounts = list("itemAmount");
  const kinds = list("itemKind");
  const r = await runAction(async () => {
    const saved = await saveProposal(auth, id, {
      clientId: str(form, "clientId"),
      clientName: str(form, "clientName"),
      validUntil: str(form, "validUntil"),
      intro: str(form, "intro"),
      // Linha toda em branco não conta.
      items: list("itemDescription").flatMap((description, i) =>
        description.trim() || amounts[i]?.trim()
          ? [{ description, amount: amounts[i] ?? "", monthly: kinds[i] !== "unico" }]
          : [],
      ),
      dueDay: str(form, "dueDay"),
      startsOn: str(form, "startsOn"),
      months: str(form, "months"),
      agency: str(form, "agency"),
      client: str(form, "client"),
      terms: str(form, "terms"),
    });
    return { data: saved, message: "Proposta salva." };
  });
  if (r.status === "ok" && !id) redirect(`/financeiro/propostas/${r.data!.id}`);
  if (r.status === "ok") refresh();
  return r;
}

export async function sendProposalAction(
  _prev: ActionState<{ url: string }>,
  form: FormData,
): Promise<ActionState<{ url: string }>> {
  const auth = await requireAuth();
  return runAction(async () => {
    const data = await sendProposal(auth, str(form, "id"));
    refresh();
    return { data };
  });
}

export async function reopenProposalAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const auth = await requireAuth();
  return runAction(async () => {
    await reopenProposal(auth, str(form, "id"));
    refresh();
    return { message: "Voltou para rascunho. O link anterior não abre mais." };
  });
}

export async function deleteProposalAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const auth = await requireAuth();
  const r = await runAction(async () => deleteProposal(auth, str(form, "id")));
  if (r.status === "ok") redirect("/financeiro/propostas");
  return r;
}

export async function contractProposalAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const auth = await requireAuth();
  return runAction(async () => {
    await contractFromProposal(auth, str(form, "id"));
    refresh();
    return { message: "Contrato criado no Financeiro." };
  });
}
