import { execFileSync } from "node:child_process";
import { expect, test } from "@playwright/test";
import { E2E_ENV } from "../../playwright.config";
import { login, shot } from "./helpers";

/**
 * Campanhas: tela vazia com o próximo passo, lista com vereditos, colunas,
 * ordenação, diagnóstico, decisão da equipe, ideia para Criar e meta do
 * cliente. Os números entram direto no banco; a Meta não é chamada.
 */
test("campanhas: do primeiro passo ao diagnóstico e à meta do cliente", async ({ page }) => {
  await login(page);

  // Sem conta ligada: um passo só, o próximo.
  await page.goto("/campanhas");
  await expect(page.getByText("Nenhuma campanha por aqui ainda.")).toBeVisible();
  await expect(page.locator("main").getByRole("link", { name: "Conectar em Integrações" })).toHaveAttribute(
    "href",
    "/integracoes#campanhas",
  );
  await page.goto("/clientes");
  await page.getByLabel("Nome do cliente").fill("Ótica Boa Vista");
  await page.getByRole("button", { name: "Cadastrar cliente" }).click();
  await expect(page).toHaveURL(/\/clientes\/[0-9a-f-]+\?aba=marca/);
  const clientUrl = page.url().split("?")[0]!;
  await page.goto(`${clientUrl}?aba=trafego`);
  await expect(page.getByText("A Meta ainda não está conectada.")).toBeVisible();

  execFileSync("npx", ["tsx", "--conditions=react-server", "tests/e2e/seed-ads.ts", "Ótica Boa Vista", "Ótica Clara"], {
    env: { ...process.env, ...E2E_ENV },
    stdio: "inherit",
  });

  // Lista: a pior primeiro, com ponto e texto; a sigla se explica pelo teclado.
  await page.getByRole("navigation").getByRole("link", { name: "Campanhas" }).first().click();
  await expect(page).toHaveURL(/\/campanhas$/);
  const rows = page.locator("tbody tr");
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0)).toContainText("Armações, público novo");
  await expect(rows.nth(0)).toContainText("Ruim");
  await expect(rows.nth(1)).toContainText("Catálogo, remarketing");
  await expect(rows.nth(1)).toContainText("Boa");
  await page.getByRole("link", { name: "ROAS" }).focus();
  await expect(page.getByRole("tooltip").filter({ hasText: "Retorno sobre o gasto" })).toBeVisible();
  await shot(page, "17-campanhas");

  // Ordenar por gasto: a seta aparece só na coluna ordenada.
  await page.getByRole("link", { name: "Gasto" }).click();
  await expect(page).toHaveURL(/ordem=gasto/);
  await expect(page.locator("th[aria-sort]")).toHaveCount(1);
  await expect(page.locator('th[aria-sort="descending"]')).toContainText("Gasto");
  await expect(rows.nth(0)).toContainText("Catálogo, remarketing");

  // Escolha de colunas: vale também depois de recarregar.
  await expect(page.getByRole("columnheader", { name: "CPM" })).toHaveCount(0);
  await page.getByText("Colunas", { exact: true }).click();
  await page.getByRole("checkbox", { name: "CPM" }).check();
  await page.getByRole("button", { name: "Aplicar" }).click();
  await expect(page.getByRole("columnheader", { name: "CPM" })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("columnheader", { name: "CPM" })).toBeVisible();

  // Filtro sem resultado: diz o que fazer.
  await page.getByLabel("Veredito").selectOption("atencao");
  await page.getByRole("button", { name: "Filtrar" }).click();
  await expect(page.getByText("Nenhuma campanha com veredito Atenção neste filtro.")).toBeVisible();
  await page.getByRole("link", { name: "Ver todos os vereditos" }).click();

  // Campanha: o motivo com os números, a recomendação e a decisão da equipe.
  await page.getByRole("link", { name: "Armações, público novo" }).click();
  await expect(page.getByRole("heading", { name: "Armações, público novo" })).toBeVisible();
  await expect(page.getByText(/^R\$ [\d.,]+ gastos em 7 dias sem nenhum resultado\.$/).first()).toBeVisible();
  await expect(page.getByText("Gasto sem resultado")).toBeVisible();
  await expect(page.getByText("Prove em casa")).toBeVisible();
  const chart = page.getByRole("group", { name: /Gráfico por dia/ });
  await chart.focus();
  await page.keyboard.press("End");
  await expect(page.getByText(/gasto R\$ [\d.,]+ · 0 compras/)).toBeVisible();
  await page.getByRole("link", { name: "Últimos 28 dias" }).click();
  await expect(page).toHaveURL(/periodo=28/);

  await page.getByRole("button", { name: "Feito" }).click();
  await expect(page.getByRole("button", { name: "Reabrir" })).toBeVisible();
  await page.reload();
  await page.getByRole("button", { name: "Reabrir" }).click();
  await expect(page.getByRole("button", { name: "Feito" })).toBeVisible();

  // Com IA (nos testes, a de demonstração): explicação identificada e ideias. Em produção sem chave, o botão não existe.
  const explain = page.getByRole("button", { name: "Explicar com IA" });
  if (process.env.E2E_PROD === "1") await expect(explain).toHaveCount(0);
  else {
    await explain.click();
    await expect(page.getByRole("heading", { name: /Explicação da IA/ })).toContainText("Demonstração");
    await shot(page, "18-campanha");
  }

  // A ideia vira o pedido de uma peça, já no cliente certo.
  await page.getByRole("link", { name: "Criar peça com esta ideia" }).first().click();
  await expect(page).toHaveURL(/\/criar\?campanha=/);
  await expect(page.getByLabel("Cliente", { exact: true }).locator("option:checked")).toHaveText("Ótica Boa Vista");

  // Aba Tráfego: a meta nova muda o veredito na hora.
  await page.goto(`${clientUrl}?aba=trafego`);
  const catalog = page.locator("tbody tr").filter({ hasText: "Catálogo, remarketing" });
  await expect(catalog).toContainText("Boa");
  await page.getByLabel("ROAS desejado").fill("9");
  await page.getByRole("button", { name: "Salvar meta" }).click();
  await expect(catalog).toContainText("Ruim");
  await shot(page, "19-trafego");
});
