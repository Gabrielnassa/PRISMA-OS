/**
 * Prepara a hospedagem sem VPS: banco e arquivos no Supabase e as variáveis
 * para colar na Hostinger. Com uma instalação atual (Codespace, Mac), copia os
 * clientes, as peças e os arquivos. Passo a passo em docs/HOSTINGER.md.
 *
 *   npm run hospedar
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { loadDotEnv } from "./load-env";
import { ask, askHidden } from "./prompt";

loadDotEnv();

const fail = (m: string): never => {
  console.error(`\n${m}`);
  process.exit(1);
};

console.log(`
PRISMA OS: hospedagem sem VPS

Tenha à mão, do painel do Supabase:
  1. Connect > Session pooler: o endereço que começa com postgresql://
  2. A senha do banco (escolhida ao criar o projeto)
  3. Project Settings > API Keys: a chave secreta (sb_secret_...)
  4. Opcional: Database > Settings > SSL: o arquivo do certificado
`);

const pooler = (process.env.SUPABASE_POOLER_URL || (await ask("Endereço do Session pooler: "))).replace(
  /\[?YOUR-PASSWORD\]?/i,
  "SENHA",
);
let base: URL;
try {
  base = new URL(pooler);
} catch {
  fail("Endereço inválido. Copie a linha inteira, começando com postgresql://");
}
const ref = decodeURIComponent(base!.username).match(/\.([a-z0-9]{20})$/)?.[1];
if (!ref) fail("Esse não é o endereço do Session pooler: o usuário precisa terminar com o código do projeto.");
if (base!.port === "6543") fail("Esse é o Transaction pooler (porta 6543). Copie o Session pooler (porta 5432).");
base!.password = process.env.SUPABASE_DB_PASSWORD || (await askHidden("Senha do banco (não aparece): "));
const supabaseUrl = process.env.SUPABASE_URL || `https://${ref}.supabase.co`;
const secretKey = process.env.SUPABASE_SECRET_KEY || (await askHidden("Chave secreta do projeto (não aparece): "));
const certPath = process.env.SUPABASE_CERT ?? (await optional("Caminho do certificado (Enter para pular): "));
const ca = certPath ? fs.readFileSync(certPath, "utf8") : "";
const domain = (process.env.PRISMA_DOMINIO || (await ask("Domínio do PRISMA (ex.: app.suaagencia.com.br): ")))
  .replace(/^https?:\/\//, "")
  .replace(/\/.*$/, "");
// Sem o certificado, a conexão é criptografada, mas a identidade do servidor não é conferida.
if (!ca && base!.hostname !== "localhost") base!.searchParams.set("sslmode", "no-verify");

async function optional(question: string): Promise<string> {
  const { createInterface } = await import("node:readline/promises");
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const answer = (await rl.question(question)).trim();
  rl.close();
  return answer;
}

const { prepareRoles } = await import("../src/server/ops/managed-database");
const { migrate } = await import("../src/server/db/migrate");
const { copyDatabase, copyFiles } = await import("../src/server/ops/copy-installation");
const { LocalStorageDriver } = await import("../src/server/storage");
const { SupabaseStorageDriver } = await import("../src/server/storage/supabase");

const sourceUrl = process.env.MIGRATION_DATABASE_URL;
const sourceCa = process.env.DATABASE_CA_CERT ?? "";
let copied = false;

try {
  console.log("\nPreparando o banco...");
  const { ownerUrl, appUrl } = await prepareRoles(base!.toString(), ca);
  process.env.DATABASE_CA_CERT = ca;
  const m = await migrate({ migrationUrl: ownerUrl, appUrl, log: (l) => console.log(`  ${l}`) });
  for (const w of m.warnings) console.warn(`  AVISO: ${w}`);

  console.log("Preparando a pasta de arquivos...");
  const storage = new SupabaseStorageDriver({ url: supabaseUrl, secretKey, bucket: "prisma" });
  await storage.ensureBucket();
  const health = await storage.healthCheck();
  if (!health.ok) throw new Error(health.detail);

  const wants = sourceUrl
    ? (process.env.PRISMA_COPIAR ?? (await ask("Copiar os clientes e peças desta instalação? (sim/não): ")))
    : "não";
  if (sourceUrl && /^s/i.test(wants)) {
    console.log("Copiando o banco...");
    process.env.DATABASE_CA_CERT = sourceCa;
    await migrate({ migrationUrl: sourceUrl });
    const counts = await copyDatabase({ sourceUrl, targetUrl: ownerUrl, sourceCa, targetCa: ca });
    console.log(`  ${counts.clients ?? 0} clientes e ${counts.content_items ?? 0} peças.`);
    console.log("Copiando os arquivos...");
    const n = await copyFiles(new LocalStorageDriver(process.env.STORAGE_LOCAL_DIR ?? "./storage"), storage);
    console.log(`  ${n} arquivos.`);
    copied = true;
  }

  // A chave precisa ser a mesma da origem: é ela que abre as conexões e chaves já salvas.
  const currentKey =
    process.env.APP_SECRET_KEY ||
    (fs.existsSync(".devcontainer/.chave-secreta")
      ? fs.readFileSync(".devcontainer/.chave-secreta", "utf8").trim()
      : "");
  const vars: Record<string, string> = {
    APP_URL: `https://${domain}`,
    DATABASE_URL: appUrl,
    MIGRATION_DATABASE_URL: ownerUrl,
    MIGRATE_ON_START: "true",
    DATABASE_POOL_MAX: "5",
    ...(ca ? { DATABASE_CA_CERT: Buffer.from(ca).toString("base64") } : {}),
    STORAGE_DRIVER: "supabase",
    SUPABASE_URL: supabaseUrl,
    SUPABASE_SECRET_KEY: secretKey,
    SUPABASE_BUCKET: "prisma",
    WORKER_MODE: "agendado",
    TASKS_SECRET: crypto.randomBytes(32).toString("hex"),
    APP_SECRET_KEY: (copied && currentKey) || crypto.randomBytes(32).toString("hex"),
    TRUST_PROXY: "true",
    TZ: "America/Sao_Paulo",
    ...(copied ? {} : { SETUP_CODE: crypto.randomBytes(9).toString("hex") }),
  };
  if (copied && !currentKey)
    console.warn(
      "\nAVISO: não achei a APP_SECRET_KEY desta instalação. As chaves e conexões salvas em Integrações terão de ser refeitas.",
    );
  const dir = path.resolve("hospedagem");
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const envFile = path.join(dir, "variaveis.env");
  fs.writeFileSync(
    envFile,
    `${Object.entries(vars)
      .map(([k, v]) => `${k}=${v}`)
      .join("\n")}\n`,
    { mode: 0o600 },
  );
  const cronFile = path.join(dir, "tarefa-agendada.txt");
  fs.writeFileSync(
    cronFile,
    `curl -s -X POST -H "Authorization: Bearer ${vars.TASKS_SECRET}" https://${domain}/api/tarefas\n`,
    { mode: 0o600 },
  );
  console.log(`
Pronto. Dois arquivos foram criados (contêm senhas: não envie a ninguém, apague depois de usar):
  hospedagem/variaveis.env          importe em Environment variables, na Hostinger
  hospedagem/tarefa-agendada.txt    comando do Cron Job, a cada 5 minutos ou menos
${copied ? "\nSeus logins continuam os mesmos." : `\nNo primeiro acesso, use o código: ${vars.SETUP_CODE}`}
Próximo passo: docs/HOSTINGER.md, parte 3.`);
} catch (err) {
  fail(`Não foi possível concluir: ${(err as Error).message}\nNada foi alterado na instalação atual.`);
}
