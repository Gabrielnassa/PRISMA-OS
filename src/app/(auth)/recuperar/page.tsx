import type { Metadata } from "next";
import Link from "next/link";
import { AuthShell } from "../auth-shell";
import { RequestResetForm } from "./forms";

export const metadata: Metadata = { title: "Recuperar senha" };

export default function RecoverPage() {
  return (
    <AuthShell>
      <h1 className="text-lg leading-none font-semibold text-fg">Recuperar senha</h1>
      <p className="mt-3 mb-8 text-md leading-relaxed text-muted">
        Enviamos um link para criar uma senha nova. Ele vale por 1 hora.
      </p>
      <RequestResetForm />
      <div className="mt-8 border-t border-line pt-5 text-base leading-relaxed text-muted">
        <p>O link não chegou? Peça uma senha temporária a quem administra a agência, em Equipe.</p>
        <p className="mt-2">
          Cuida do servidor?{" "}
          <Link href="/recuperar/codigo" className="text-accent underline">
            Use o código do servidor
          </Link>
          .
        </p>
      </div>
      <p className="mt-5 text-base">
        <Link href="/login" className="text-muted hover:text-fg hover:underline">
          Voltar para o login
        </Link>
      </p>
    </AuthShell>
  );
}
