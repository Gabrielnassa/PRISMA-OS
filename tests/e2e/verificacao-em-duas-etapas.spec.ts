import { expect, test } from "@playwright/test";
import pg from "pg";
import { E2E_ENV } from "../../playwright.config";
import { currentStep, totpAt } from "../../src/server/auth/totp";
import { ADMIN, login } from "./helpers";

// Se o roteiro parar no meio, os outros continuam entrando só com a senha.
test.afterAll(async () => {
  const db = new pg.Client({ connectionString: E2E_ENV.MIGRATION_DATABASE_URL });
  await db.connect();
  await db.query("DELETE FROM user_two_factor");
  await db.end();
});

test("duas etapas: ligar, entrar com o código, recusar código errado e desligar com um de reserva", async ({
  page,
  browser,
}) => {
  await login(page);
  await page.goto("/configuracoes");
  await page.locator("#tf-password").fill(ADMIN.password);
  await page.getByRole("button", { name: "Ligar duas etapas" }).click();
  await expect(page.getByAltText("QR code para o aplicativo autenticador")).toBeVisible();
  const secret = (await page.locator("#duas-etapas code").innerText()).replace(/\s/g, "");
  await page.locator("#tf-code").fill(totpAt(secret, currentStep()));
  await page.getByRole("button", { name: "Confirmar e ligar" }).click();
  await expect(page.getByText("Guarde estes códigos de reserva")).toBeVisible();
  const [reserve] = await page.locator("#duas-etapas li").allInnerTexts();

  const other = await browser.newContext({ locale: "pt-BR" });
  const phone = await other.newPage();
  await phone.goto("/login");
  await phone.getByLabel("E-mail").fill(ADMIN.email);
  await phone.getByLabel("Senha").fill(ADMIN.password);
  await phone.getByRole("button", { name: "Entrar" }).click();
  await expect(phone).toHaveURL(/\/login\/codigo/);
  // Só a senha não abre nada.
  await phone.goto("/clientes");
  await expect(phone).toHaveURL(/\/login/);
  await phone.goto("/login/codigo");
  await phone.getByLabel("Código", { exact: true }).fill("000000");
  await phone.getByRole("button", { name: "Confirmar" }).click();
  await expect(phone.locator("main").getByRole("alert")).toBeVisible();
  // O código usado para ligar não vale de novo: vai o do intervalo seguinte, que o sistema já aceita.
  await phone.getByLabel("Código", { exact: true }).fill(totpAt(secret, currentStep() + 1));
  await phone.getByRole("button", { name: "Confirmar" }).click();
  await expect(phone).toHaveURL(/\/$/);

  await phone.goto("/configuracoes");
  await expect(phone.getByText("Restam 8 códigos de reserva.")).toBeVisible();
  await phone.locator("#tf-password").fill(ADMIN.password);
  await phone.locator("#tf-code").fill(reserve!);
  await phone.getByRole("button", { name: "Desligar duas etapas" }).click();
  await expect(phone.getByRole("button", { name: "Ligar duas etapas" })).toBeVisible();
  await other.close();
});
