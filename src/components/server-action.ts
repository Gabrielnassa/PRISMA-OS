"use client";

import { useActionState } from "react";
import { unstable_isUnrecognizedActionError } from "next/navigation";
import type { ActionState } from "@/server/actions";

const OFFLINE =
  "Sem resposta do servidor. Confira a internet. O que você preencheu continua aqui, mas não deu para confirmar se foi salvo: antes de repetir, veja se já aparece.";
const UPDATED =
  "O sistema foi atualizado enquanto esta página estava aberta. Copie o que escreveu, recarregue a página e tente de novo.";

/** O pedido não chegou, ou a resposta não voltou (rede caiu, servidor reiniciando). */
function isConnectionFailure(err: unknown): boolean {
  if (!(err instanceof Error) || "digest" in err) return false;
  if (err instanceof TypeError) return /fetch|network|load failed|cancelled/i.test(err.message);
  return err.message.startsWith("An unexpected response was received");
}

/**
 * Chama uma Server Action sem deixar a queda de rede derrubar a tela: a falha
 * volta como um erro comum e o que foi digitado continua no lugar.
 * Redirecionamentos e erros do próprio servidor seguem o caminho normal.
 */
export async function callAction<T>(run: () => Promise<ActionState<T>>): Promise<ActionState<T>> {
  try {
    return await run();
  } catch (err) {
    if (unstable_isUnrecognizedActionError(err)) return { status: "error", message: UPDATED };
    if (isConnectionFailure(err)) return { status: "error", message: OFFLINE };
    throw err;
  }
}

/** useActionState para formulários, com a proteção de callAction. */
export function useServerAction<T = undefined>(
  action: (prev: ActionState<T>, form: FormData) => Promise<ActionState<T>>,
) {
  return useActionState((prev: ActionState<T>, form: FormData) => callAction(() => action(prev, form)), {
    status: "idle",
  } as ActionState<T>);
}
