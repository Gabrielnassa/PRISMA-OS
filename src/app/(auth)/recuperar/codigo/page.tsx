import crypto from "node:crypto";
import type { Metadata } from "next";
import { connection } from "next/server";
import { CopyButton } from "@/components/copy-button";
import { recoveryCodeReady } from "@/server/auth/recovery";
import { AuthShell } from "../../auth-shell";
import { ServerCodeForm } from "../forms";

export const metadata: Metadata = { title: "Código do servidor" };

export default async function ServerCodePage() {
  await connection();
  const ready = recoveryCodeReady();
  const suggestion = crypto.randomBytes(15).toString("hex");
  return (
    <AuthShell>
      <h1 className="text-lg leading-none font-semibold text-fg">Código do servidor</h1>
      {ready ? (
        <>
          <p className="mt-3 mb-8 text-md leading-relaxed text-muted">
            O código vale uma vez. Depois de entrar, apague RECOVERY_CODE da configuração do servidor.
          </p>
          <ServerCodeForm />
        </>
      ) : (
        <>
          <p className="mt-3 mb-5 text-md leading-relaxed text-muted">
            Serve para quem perdeu a senha e não recebe o e-mail. Só quem tem acesso à hospedagem consegue usar.
          </p>
          <ol className="list-decimal space-y-3 pl-5 text-base leading-relaxed text-fg">
            <li>No painel da hospedagem, abra as variáveis de ambiente do site.</li>
            <li>
              Crie <code className="font-mono">RECOVERY_CODE</code> com 20 caracteres ou mais. Pode usar este:
              <span className="mt-1 flex flex-wrap items-center gap-2">
                <code className="font-mono text-sm break-all select-all">{suggestion}</code>
                <CopyButton text={suggestion} />
              </span>
            </li>
            <li>Reinicie o site e volte a esta página.</li>
          </ol>
        </>
      )}
    </AuthShell>
  );
}
