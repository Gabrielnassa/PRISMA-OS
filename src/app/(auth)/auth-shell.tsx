import type { ReactNode } from "react";
import { PrismaWordmark } from "@/components/brand/logo";

/** Moldura das telas de acesso: só a marca e o formulário. */
export function AuthShell({ children }: { children: ReactNode }) {
  return (
    <main className="flex min-h-dvh flex-col items-center justify-center bg-surface px-4 py-10">
      <div className="w-full max-w-[380px]">
        <PrismaWordmark />
        <div className="mt-6 rounded-md border border-line bg-bg px-6 py-8">{children}</div>
        <p className="mt-4 text-sm text-muted">Acesso restrito à equipe da agência.</p>
      </div>
    </main>
  );
}
