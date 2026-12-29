import { z } from "zod";
import type { AiProvider, PingResult } from "./types";

/** Chamada mínima real, pelo mesmo caminho das skills: confirma chave, modelo e formato. */
export async function pingProvider(provider: Pick<AiProvider, "generateStructured">): Promise<PingResult> {
  try {
    const res = await provider.generateStructured({
      system: "Responda apenas com o JSON solicitado.",
      context: "Verificação de conectividade do PRISMA OS.",
      task: 'Retorne {"ok": true}.',
      schema: z.object({ ok: z.boolean() }),
      maxTokens: 2000,
      effort: "low",
    });
    return {
      ok: res.data.ok === true,
      detail: `Resposta recebida do modelo ${res.model}.`,
      usage: res.usage,
      model: res.model,
    };
  } catch (err) {
    return { ok: false, detail: (err as Error).message };
  }
}
