/**
 * Define qual conta vê a atividade das outras pessoas (página Atividade), ou nenhuma.
 * Uso: npm run atividade -- --email email@dominio.com
 *      npm run atividade -- --desligar
 */
import { loadDotEnv } from "./load-env";

loadDotEnv();

const i = process.argv.indexOf("--email");
const email = i >= 0 ? process.argv[i + 1] : undefined;
const off = process.argv.includes("--desligar");
if (Boolean(email) === off) {
  console.error("Uso: npm run atividade -- --email voce@dominio.com\n     npm run atividade -- --desligar");
  process.exit(1);
}

const { setPrincipalAccount } = await import("../src/server/services/team-setup");
const { closePool } = await import("../src/server/db/pool");
try {
  await setPrincipalAccount(email ?? null);
  console.log(
    email
      ? `Pronto. ${email} vê a página Atividade. As outras pessoas leem em Configurações que isso acontece.`
      : "Pronto. Nenhuma conta vê a atividade das outras.",
  );
} catch (err) {
  console.error((err as Error).message);
  process.exitCode = 1;
} finally {
  await closePool();
}
