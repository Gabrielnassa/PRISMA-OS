"use server";

import { refresh } from "next/cache";
import { requireAuth } from "@/server/auth/next";
import { runAction, type ActionState } from "@/server/actions";
import { ValidationError } from "@/server/errors";
import { deleteContents } from "@/server/services/deletion";
import { assignMany } from "@/server/services/tasks";
import { plural } from "@/lib/text";

/** Exclusão definitiva em lote (lista de conteúdos e aba Conteúdos do cliente). */
export async function deleteContentsAction(ids: string[]): Promise<ActionState<{ deleted: string[] }>> {
  const auth = await requireAuth();
  return runAction(async () => {
    const r = await deleteContents(auth, Array.isArray(ids) ? ids.map(String) : []);
    refresh();
    const parts: string[] = [];
    if (r.deleted.length)
      parts.push(r.deleted.length === 1 ? "1 conteúdo excluído." : `${r.deleted.length} conteúdos excluídos.`);
    if (r.skipped.length)
      parts.push(
        r.skipped.length === 1
          ? "1 conteúdo em geração ficou de fora: aguarde terminar."
          : `${r.skipped.length} conteúdos em geração ficaram de fora: aguarde terminar.`,
      );
    if (!parts.length) parts.push("Nenhum conteúdo encontrado para excluir.");
    return { message: parts.join(" "), data: { deleted: r.deleted.map((d) => d.id) } };
  });
}

/** Ação em lote da lista: `resp:<id da pessoa | none>`, `prazo` (com a data) ou `prazo:none`. */
export async function bulkContentsAction(ids: string[], op: string, extra: string): Promise<ActionState> {
  const auth = await requireAuth();
  return runAction(async () => {
    const [kind, value = ""] = String(op).split(":");
    const none = value === "none";
    let patch: Parameters<typeof assignMany>[2];
    if (kind === "resp" && value) patch = { assigneeId: none ? null : value };
    else if (kind === "prazo") patch = { dueDate: none ? null : String(extra ?? "") };
    else throw new ValidationError("Escolha uma ação.");
    const r = await assignMany(auth, Array.isArray(ids) ? ids.map(String) : [], patch);
    refresh();
    const what = kind === "resp" ? "Responsável" : "Prazo";
    const done = `${what} atualizado em ${plural(r.changed, "conteúdo", "conteúdos")}.`;
    return {
      message: r.skipped
        ? `${done} ${plural(r.skipped, "ficou", "ficaram")} de fora: a pessoa não acessa o cliente.`
        : done,
    };
  });
}
