/**
 * Deixa o PRISMA OS com dois logins: o seu (conta principal, que vê a
 * atividade) e o do sócio. As senhas são pedidas no terminal e só o hash vai
 * para o banco.
 * Uso: npm run acessos
 */
import { loadDotEnv } from "./load-env";
import { ask, askNewPassword } from "./prompt";

loadDotEnv();

const { currentLogins, setupTwoLogins } = await import("../src/server/services/team-setup");
const { createOrganizationWithOwner } = await import("../src/server/services/organizations");
const { closePool } = await import("../src/server/db/pool");

async function readLogin(title: string) {
  console.log(`\n${title}`);
  const name = await ask("  Nome: ");
  const email = await ask("  E-mail de login: ");
  console.log("  A senha não aparece enquanto você digita. Digite e aperte Enter.");
  return { name, email, password: await askNewPassword() };
}

try {
  const current = await currentLogins();
  if (current) {
    console.log(`Agência: ${current.organizationName}\nLogins ativos hoje:`);
    current.logins.forEach((l, i) => console.log(`  ${i + 1}. ${l.name} <${l.email}>`));
  }
  const principal = await readLogin("1. Seu acesso (conta principal, vê a atividade)");
  const partner = await readLogin("2. Acesso do sócio (acesso a tudo, menos à atividade)");
  let principalFrom: string | undefined;
  const taken = [principal.email, partner.email].map((e) => e.trim().toLowerCase());
  const options = current?.logins.filter((l) => !taken.includes(l.email)) ?? [];
  if (current && options.length && !current.logins.some((l) => l.email === taken[0])) {
    console.log("\nQual destes é o seu acesso de hoje? Ele passa a usar o e-mail novo e mantém o seu histórico.");
    options.forEach((l, i) => console.log(`  ${i + 1}. ${l.name} <${l.email}>`));
    const choice = Number(await ask("Número (0 = nenhum, criar do zero): "));
    if (!Number.isInteger(choice) || choice < 0 || choice > options.length) throw new Error("Opção inválida.");
    principalFrom = options[choice - 1]?.userId;
  }
  const off = options.filter((l) => l.userId !== principalFrom);
  if (off.length) {
    console.log(`\nEstes logins serão desativados: ${off.map((l) => l.email).join(", ")}`);
    if ((await ask("Continuar? (sim/não): ")).toLowerCase() !== "sim") throw new Error("Nada foi alterado.");
  }
  const organizationId =
    current?.organizationId ??
    (
      await createOrganizationWithOwner({
        organizationName: await ask("\nNome da agência: "),
        ownerName: principal.name,
        ownerEmail: principal.email,
        password: principal.password,
        onlyFirst: true,
      })
    ).organizationId;
  await setupTwoLogins({ organizationId, principal, partner, principalFrom });
  console.log(`\nPronto. Logins ativos:\n  ${taken[0]} (principal)\n  ${taken[1]}`);
} catch (err) {
  console.error(`\n${(err as Error).message}`);
  process.exitCode = 1;
} finally {
  await closePool();
}
