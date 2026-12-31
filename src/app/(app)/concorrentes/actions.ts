"use server";

import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { requireAuth } from "@/server/auth/next";
import { runAction, str, type ActionState } from "@/server/actions";
import {
  addCompetitorAd,
  closeCompetitorAd,
  createCompetitor,
  deleteCompetitor,
  refreshCompetitor,
  syncCompetitor,
  updateCompetitor,
} from "@/server/services/competitors";

const fields = (form: FormData) => ({
  name: str(form, "name"),
  instagram: str(form, "instagram"),
  website: str(form, "website"),
  notes: str(form, "notes"),
});

export async function createCompetitorAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const auth = await requireAuth();
  return runAction(async () => {
    const { id } = await createCompetitor(auth, str(form, "clientId"), fields(form));
    // Se a leitura falhar, o motivo aparece na própria ficha.
    await syncCompetitor(id);
    redirect(`/concorrentes/${id}`);
  });
}

export async function updateCompetitorAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const auth = await requireAuth();
  return runAction(async () => {
    await updateCompetitor(auth, str(form, "id"), fields(form));
    refresh();
    return { message: "Concorrente atualizado." };
  });
}

export async function deleteCompetitorAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const auth = await requireAuth();
  return runAction(async () => {
    await deleteCompetitor(auth, str(form, "id"));
    redirect("/concorrentes");
  });
}

export async function refreshCompetitorAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const auth = await requireAuth();
  return runAction(async () => {
    await refreshCompetitor(auth, str(form, "id"));
    refresh();
    return { message: "Números atualizados." };
  });
}

export async function addCompetitorAdAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const auth = await requireAuth();
  return runAction(async () => {
    await addCompetitorAd(auth, str(form, "id"), {
      offer: str(form, "offer"),
      url: str(form, "url"),
      seenOn: str(form, "seenOn"),
    });
    refresh();
    return { message: "Anúncio registrado." };
  });
}

export async function closeCompetitorAdAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const auth = await requireAuth();
  return runAction(async () => {
    const gone = str(form, "op") === "saiu";
    await closeCompetitorAd(auth, str(form, "adId"), gone ? "saiu" : "remover");
    refresh();
    return { message: gone ? "Marcado como fora do ar." : "Registro removido." };
  });
}
