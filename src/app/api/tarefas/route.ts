import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { env } from "@/server/env";
import { startWorkerRun } from "@/server/jobs/kick";

export const dynamic = "force-dynamic";

const digest = (v: string) => crypto.createHash("sha256").update(v).digest();

/**
 * Chamada pela tarefa agendada da hospedagem (Hostinger sem VPS). Responde na
 * hora e processa a fila em segundo plano, porque uma requisição ali tem no
 * máximo 120 segundos. Protegida por TASKS_SECRET no cabeçalho Authorization.
 */
export async function POST(request: Request) {
  const secret = env().TASKS_SECRET;
  const sent = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? "";
  if (!secret || !crypto.timingSafeEqual(digest(sent), digest(secret)))
    return NextResponse.json({ error: "Não autorizado." }, { status: 401 });
  if (env().WORKER_MODE !== "agendado")
    return NextResponse.json(
      { error: "O processamento já é feito por um worker próprio (WORKER_MODE=processo)." },
      { status: 409 },
    );
  const started = startWorkerRun();
  return NextResponse.json({ status: started ? "iniciado" : "em andamento" }, { status: 202 });
}
