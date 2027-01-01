import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getAuth } from "@/server/auth/next";
import { setupAvailable } from "@/server/services/setup";
import { AuthShell } from "../auth-shell";
import Link from "next/link";
import { Alert } from "@/components/ui";
import { LoginForm } from "./login-form";

export const metadata: Metadata = { title: "Entrar" };

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string; senha?: string }>;
}) {
  if (await getAuth()) redirect("/");
  if (await setupAvailable()) redirect("/primeiro-acesso");
  const { next, senha } = await searchParams;
  return (
    <AuthShell>
      <h1 className="text-lg leading-none font-semibold text-fg">Entrar</h1>
      <p className="mt-3 mb-8 text-md leading-relaxed text-muted">Use o e-mail e a senha da sua conta.</p>
      {senha === "nova" ? (
        <div className="mb-6">
          <Alert tone="success">Senha trocada. Entre com a nova.</Alert>
        </div>
      ) : null}
      <LoginForm next={next ?? "/"} />
      <p className="mt-8 border-t border-line pt-5 text-base leading-relaxed text-muted">
        <Link href="/recuperar" className="text-accent hover:underline">
          Esqueci a senha
        </Link>
      </p>
    </AuthShell>
  );
}
