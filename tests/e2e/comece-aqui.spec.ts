import fs from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { expect, test, type Page } from "@playwright/test";

const PAGE = pathToFileURL(path.resolve("hostinger/COMECE-AQUI.html")).toString();
const REF = "abcdefghijklmnopqrst";
const POOLER = `postgresql://postgres.${REF}:[YOUR-PASSWORD]@aws-1-sa-east-1.pooler.supabase.com:5432/postgres`;

async function fill(page: Page, v: { pooler?: string; senha?: string; chave?: string; dominio?: string }) {
  await page.getByLabel("Endereço do Session pooler").fill(v.pooler ?? POOLER);
  await page.getByLabel("Senha do banco").fill(v.senha ?? "se#nha/@ 1%");
  await page.getByLabel("Chave secreta do projeto").fill(v.chave ?? "sb_secret_teste-0123456789");
  await page.getByLabel("Endereço do PRISMA").fill(v.dominio ?? "https://App.Agencia.com.br/login");
}

async function download(page: Page) {
  const [file] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("button", { name: "Baixar variaveis.env" }).click(),
  ]);
  expect(file.suggestedFilename()).toBe("variaveis.env");
  const text = await fs.readFile((await file.path())!, "utf8");
  const lines = text.split("\n").filter((l) => l && !l.startsWith("#"));
  return {
    text,
    vars: Object.fromEntries(lines.map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)])),
  };
}

test("o guia do zip gera a configuração completa, sem usar a internet", async ({ page, context }) => {
  const requests: string[] = [];
  page.on("request", (r) => !/^(file|blob|data):/.test(r.url()) && requests.push(r.url()));
  await context.setOffline(true);
  await page.goto(PAGE);
  await fill(page, {});
  const { text, vars } = await download(page);

  // Tudo o que o modelo do zip pede vem preenchido: o Deploy da Hostinger não fica travado.
  const template = await fs.readFile("hostinger/modelo.env", "utf8");
  for (const key of template.matchAll(/^([A-Z_]+)=/gm)) expect(vars[key[1]!], key[1]).toBeTruthy();

  const admin = new URL(vars.SUPABASE_ADMIN_URL!);
  expect(admin.username).toBe(`postgres.${REF}`);
  expect(decodeURIComponent(admin.password)).toBe("se#nha/@ 1%");
  const [owner, app] = [new URL(vars.MIGRATION_DATABASE_URL!), new URL(vars.DATABASE_URL!)];
  expect([owner.username, app.username]).toEqual([`prisma_owner.${REF}`, `prisma_app_login.${REF}`]);
  expect(new Set([owner.password, app.password, admin.password]).size).toBe(3);
  for (const u of [admin, owner, app]) {
    expect(u.host).toBe("aws-1-sa-east-1.pooler.supabase.com:5432");
    expect(u.searchParams.get("sslmode")).toBe("no-verify");
  }
  expect(vars).toMatchObject({
    APP_URL: "https://app.agencia.com.br",
    SUPABASE_URL: `https://${REF}.supabase.co`,
    WORKER_MODE: "agendado",
    MIGRATE_ON_START: "true",
  });
  expect(vars.APP_SECRET_KEY).toMatch(/^[0-9a-f]{64}$/);
  // Comentário no fim da linha seria cortado pela Hostinger.
  for (const v of Object.values(vars)) expect(v).not.toContain("#");

  const cron = `curl -s -X POST -H "Authorization: Bearer ${vars.TASKS_SECRET}" https://app.agencia.com.br/api/tarefas`;
  await expect(page.locator("#cron")).toHaveText(cron);
  expect(text).toContain(`# ${cron}`);
  await expect(page.locator("#codigo")).toHaveText(vars.SETUP_CODE!);

  // Corrigir um campo e baixar de novo mantém as chaves; com o certificado, a conexão é conferida.
  const pem = "-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----";
  await page
    .getByLabel("Certificado do banco (opcional)")
    .setInputFiles({ name: "prod-ca.crt", mimeType: "application/x-x509-ca-cert", buffer: Buffer.from(pem) });
  const second = (await download(page)).vars;
  expect(second.APP_SECRET_KEY).toBe(vars.APP_SECRET_KEY);
  expect(Buffer.from(second.DATABASE_CA_CERT!, "base64").toString()).toBe(pem);
  expect(second.DATABASE_URL).not.toContain("sslmode");
  expect(requests).toEqual([]);
});

test("o guia do zip explica cada campo errado e não baixa nada", async ({ page }) => {
  await page.goto(PAGE);
  let downloads = 0;
  page.on("download", () => downloads++);
  const submit = () => page.getByRole("button", { name: "Baixar variaveis.env" }).click();
  await submit();
  await expect(page.getByText("Copie a linha inteira, começando com postgresql://")).toBeVisible();
  await expect(page.getByText("Digite a senha do banco.")).toBeVisible();
  await expect(page.getByLabel("Endereço do Session pooler")).toBeFocused();

  await fill(page, { pooler: POOLER.replace("5432", "6543"), chave: "sb_publishable_abcdefghij", dominio: "agencia" });
  await submit();
  await expect(page.getByText(/Esse é o Transaction pooler/)).toBeVisible();
  await expect(page.getByText(/Essa é a chave pública/)).toBeVisible();
  await expect(page.getByText(/Digite só o endereço/)).toBeVisible();

  await fill(page, { pooler: `postgresql://postgres:[YOUR-PASSWORD]@db.${REF}.supabase.co:5432/postgres` });
  await submit();
  await expect(page.getByText(/Esse não é o endereço do Session pooler/)).toBeVisible();
  await expect(page.locator("#pronto")).toBeHidden();
  expect(downloads).toBe(0);
});
