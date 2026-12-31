import crypto from "node:crypto";
import { z } from "zod";
import { one, systemCtx, withTx } from "../db";
import { env } from "../env";
import { ForbiddenError, ValidationError } from "../errors";
import { createOrganizationWithOwner } from "./organizations";

/**
 * Primeiro acesso pela tela, para hospedagens sem terminal. Só existe enquanto
 * não há nenhuma agência cadastrada e com o SETUP_CODE definido na
 * configuração do servidor: quem não tem o código não cria a conta.
 */
let organizationExists = false;

export async function setupAvailable(): Promise<boolean> {
  if (organizationExists || !env().SETUP_CODE) return false;
  const { exists } = await withTx(systemCtx("setup.check"), (tx) =>
    one<{ exists: boolean }>(tx, "SELECT EXISTS (SELECT 1 FROM organizations) AS exists"),
  );
  organizationExists = exists;
  return !exists;
}

/** Usado nos testes: esquece que já existe uma agência. */
export function resetSetupCache(): void {
  organizationExists = false;
}

const SetupSchema = z.object({
  code: z.string().trim(),
  organizationName: z.string().trim().min(2, "Informe o nome da agência.").max(120),
  ownerName: z.string().trim().min(2, "Informe o seu nome.").max(120),
  ownerEmail: z.string().trim().toLowerCase().max(200),
  password: z.string(),
  passwordAgain: z.string(),
});

const digest = (v: string) => crypto.createHash("sha256").update(v).digest();

export async function runSetup(raw: z.input<typeof SetupSchema>): Promise<{ email: string }> {
  const parsed = SetupSchema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0]!;
    throw new ValidationError(issue.message, { [String(issue.path[0])]: issue.message });
  }
  const input = parsed.data;
  const expected = env().SETUP_CODE;
  if (!expected || !(await setupAvailable())) throw new ForbiddenError("O primeiro acesso já foi feito. Use o login.");
  if (!crypto.timingSafeEqual(digest(input.code), digest(expected)))
    throw new ValidationError("Código de instalação incorreto. Ele está em SETUP_CODE, na configuração do servidor.", {
      code: "Código incorreto.",
    });
  if (input.password !== input.passwordAgain)
    throw new ValidationError("As senhas não conferem.", { passwordAgain: "Diferente da primeira." });
  await createOrganizationWithOwner({
    organizationName: input.organizationName,
    ownerName: input.ownerName,
    ownerEmail: input.ownerEmail,
    password: input.password,
    onlyFirst: true,
  });
  organizationExists = true;
  return { email: input.ownerEmail };
}
