import type { Metadata } from "next";
import { LinkButton } from "@/components/ui";
import { resetLinkValid } from "@/server/auth/recovery";
import { AuthShell } from "../../auth-shell";
import { FinishResetForm } from "../forms";

export const metadata: Metadata = {
  title: "Criar senha nova",
  referrer: "no-referrer",
  robots: { index: false, follow: false },
};

export default async function FinishResetPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const valid = await resetLinkValid(token);
  return (
    <AuthShell>
      <h1 className="text-lg leading-none font-semibold text-fg">{valid ? "Criar senha nova" : "Link vencido"}</h1>
      <p className="mt-3 mb-8 text-md leading-relaxed text-muted">
        {valid
          ? "Ao salvar, as sessões abertas em outros aparelhos são encerradas."
          : "Este link venceu ou já foi usado. Peça outro."}
      </p>
      {valid ? <FinishResetForm token={token} /> : <LinkButton href="/recuperar">Pedir outro link</LinkButton>}
    </AuthShell>
  );
}
