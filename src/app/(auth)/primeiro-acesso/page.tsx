import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { setupAvailable } from "@/server/services/setup";
import { AuthShell } from "../auth-shell";
import { SetupForm } from "./setup-form";

export const metadata: Metadata = { title: "Primeiro acesso" };
export const dynamic = "force-dynamic";

export default async function SetupPage() {
  if (!(await setupAvailable())) redirect("/login");
  return (
    <AuthShell>
      <h1 className="text-lg font-semibold text-fg">Primeiro acesso</h1>
      <p className="mt-2 mb-6 text-base text-muted">
        Crie a agência e a sua conta de proprietário. Esta tela só aparece uma vez.
      </p>
      <SetupForm />
    </AuthShell>
  );
}
