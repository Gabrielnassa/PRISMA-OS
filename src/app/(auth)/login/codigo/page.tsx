import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getAuth, getChallenge } from "@/server/auth/next";
import { AuthShell } from "../../auth-shell";
import { LoginCodeForm } from "../login-form";

export const metadata: Metadata = { title: "Código de acesso" };

export default async function LoginCodePage({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  if (await getAuth()) redirect("/");
  if (!(await getChallenge())) redirect("/login");
  const { next } = await searchParams;
  return (
    <AuthShell>
      <h1 className="text-lg leading-none font-semibold text-fg">Código de acesso</h1>
      <p className="mt-3 mb-8 text-md leading-relaxed text-muted">
        Abra o aplicativo autenticador e digite os 6 números do PRISMA OS.
      </p>
      <LoginCodeForm next={next ?? "/"} />
      <p className="mt-8 border-t border-line pt-5 text-base leading-relaxed text-muted">
        Sem o celular? Digite um dos códigos de reserva.{" "}
        <Link href="/login" className="text-fg underline underline-offset-4">
          Entrar com outra conta
        </Link>
      </p>
    </AuthShell>
  );
}
