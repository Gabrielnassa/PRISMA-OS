import { expect, test } from "@playwright/test";
import { login } from "./helpers";

test("interface utilizável no celular, sem rolagem horizontal", async ({ page }) => {
  await login(page);
  for (const path of [
    "/",
    "/clientes",
    "/criar",
    "/calendario",
    "/conteudos",
    "/aprovacoes",
    "/publicacoes",
    "/campanhas",
    "/criativos",
    "/criativos/novo",
    "/templates",
    "/skills",
    "/skills/nova",
    "/comparar",
    "/custos",
    "/integracoes",
    "/seo",
    "/parcerias",
    "/parcerias/nova",
    "/concorrentes",
    "/financeiro",
    "/financeiro/contratos",
    "/financeiro/propostas",
    "/financeiro/propostas/nova",
    "/leads",
    "/leads/novo",
    "/leads/importar",
    "/leads/paginas",
    "/leads/paginas/nova",
    "/resultados",
    "/resultados/nps",
    "/glossario",
  ]) {
    await page.goto(path);
    await expect(page.locator("main")).toBeVisible();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow, `rolagem horizontal em ${path}`).toBeLessThanOrEqual(1);
  }
  // Página de uma peça (editor, revisão e histórico): também sem rolagem horizontal.
  await page.goto("/conteudos");
  await page.locator('main a[href^="/conteudos/"]:visible').first().click();
  await expect(page).toHaveURL(/\/conteudos\/[0-9a-f-]+/);
  await expect(page.locator("main h1")).toBeVisible();
  const contentOverflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(contentOverflow, "rolagem horizontal na página da peça").toBeLessThanOrEqual(1);
  // Campanha e aba Tráfego (dados de trafego.spec.ts): tabelas e gráfico dentro da tela.
  await page.goto("/campanhas");
  await page.locator('main a[href^="/campanhas/"]:visible').first().click();
  await expect(page.getByRole("group", { name: /Gráfico por dia/ })).toBeVisible();
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth))
    .toBeLessThanOrEqual(1);
  await page.locator('main a[href^="/clientes/"]:visible').first().click();
  await expect(page).toHaveURL(/aba=trafego/);
  await expect(page.getByRole("heading", { name: "Verba do mês" })).toBeVisible();
  const trafficOverflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(trafficOverflow, "rolagem horizontal na aba Tráfego").toBeLessThanOrEqual(1);
  await page.getByRole("button", { name: "Abrir menu" }).click();
  await page.getByRole("dialog", { name: "Menu" }).getByRole("link", { name: "Clientes" }).click();
  await expect(page).toHaveURL(/\/clientes$/);
});
