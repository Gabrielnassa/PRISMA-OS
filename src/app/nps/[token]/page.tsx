import type { Metadata } from "next";
import { cookies } from "next/headers";
import { getPublicNps } from "@/server/services/nps";
import { AnswerForm } from "./answer-form";
import { NPS_COOKIE } from "./cookie";

export const metadata: Metadata = {
  title: "Pesquisa",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

/** Página pública da pesquisa de NPS, sempre em tema claro. */
export default async function PublicNpsPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const s = await getPublicNps(token, (await cookies()).get(NPS_COOKIE)?.value ?? null);
  return (
    <div data-theme="light" className="min-h-dvh">
      <main className="mx-auto max-w-xl px-4 py-12 sm:py-20">
        {!s ? (
          <>
            <h1 className="text-lg font-semibold text-fg">Pesquisa indisponível</h1>
            <p className="mt-2 text-md text-muted">O link venceu ou foi encerrado. Obrigado pelo interesse.</p>
          </>
        ) : s.answered ? (
          <div role="status">
            <h1 className="text-lg font-semibold text-fg">Resposta registrada</h1>
            <p className="mt-2 text-md text-muted">Obrigado! Sua opinião chegou a {s.clientName}.</p>
          </div>
        ) : (
          <>
            <h1 className="mb-6 text-lg font-semibold text-fg">{s.clientName}</h1>
            <AnswerForm token={token} clientName={s.clientName} />
            <p className="mt-8 text-sm text-muted">
              A resposta é anônima: não pedimos nome nem contato. Evite escrever dados pessoais no comentário.
            </p>
          </>
        )}
      </main>
    </div>
  );
}
