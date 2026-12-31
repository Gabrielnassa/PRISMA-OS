import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { login } from "./helpers";

/** Financeiro e concorrentes, do cadastro ao uso do dia a dia. */

async function sound(page: Page) {
  const { violations } = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();
  expect(violations.map((v) => `${v.id}: ${v.nodes[0]!.target.join(" ")}`)).toEqual([]);
}

async function newClient(page: Page, name: string) {
  await page.goto("/clientes");
  await page.getByLabel("Nome do cliente").fill(name);
  await page.getByRole("button", { name: "Cadastrar cliente" }).click();
  await expect(page).toHaveURL(/\/clientes\/[0-9a-f-]+\?aba=marca/);
}

test("financeiro: contrato, cobrança paga e desfeita, despesa e cotação", async ({ page }) => {
  await login(page);
  await newClient(page, "Loja do Financeiro");
  await page.goto("/financeiro");
  await page.getByRole("link", { name: "Contratos" }).first().click();
  await expect(page).toHaveURL(/\/financeiro\/contratos/);
  const row = page.getByRole("listitem").filter({ hasText: "Loja do Financeiro" });
  await row.locator("summary").click();
  await row.getByLabel("Mensalidade (R$)").fill("abc");
  await row.getByRole("button", { name: "Salvar contrato" }).click();
  await expect(row.getByText("Informe o valor da mensalidade.")).toBeVisible();
  await row.getByLabel("Mensalidade (R$)").fill("2.500,00");
  await row.getByLabel("Dia do vencimento").fill("12");
  await row.getByRole("button", { name: "Salvar contrato" }).click();
  await expect(row.locator("summary")).toContainText("2.500,00, todo dia 12");

  await page.goto("/financeiro");
  await page.getByLabel("Cliente", { exact: true }).selectOption({ label: "Loja do Financeiro" });
  await page.locator("#cob-descricao").fill("Ensaio de fotos");
  await page.locator("#cob-valor").fill("800");
  await page.getByRole("button", { name: "Registrar cobrança" }).click();
  const charge = page.getByRole("row").filter({ hasText: "Ensaio de fotos" });
  await expect(charge).toContainText("Vence hoje");
  await charge.getByRole("button", { name: "Recebi" }).click();
  await expect(charge).toContainText("Paga em");
  await charge.getByRole("button", { name: "Desfazer" }).click();
  await expect(charge).toContainText("Vence hoje");

  await page.locator("#desp-descricao").fill("Editor de vídeo");
  await page.locator("#desp-valor").fill("150,50");
  await page.getByRole("button", { name: "Registrar despesa" }).click();
  await expect(page.getByRole("listitem").filter({ hasText: "Editor de vídeo" })).toContainText("150,50");
  await page.getByLabel("Cotação do dólar (R$)").fill("5,40");
  await page.getByRole("button", { name: "Salvar", exact: true }).click();
  await expect(page.getByText("Cotação salva.")).toBeVisible();
  await sound(page);
});

test("concorrentes: cadastro sem conta conectada diz o que falta; anúncio visto e fora do ar", async ({ page }) => {
  await login(page);
  await newClient(page, "Loja dos Concorrentes");
  await page.goto("/concorrentes");
  await page.locator("#conc-cliente").selectOption({ label: "Loja dos Concorrentes" });
  await page.getByLabel("Nome", { exact: true }).fill("Loja Rival");
  await page.getByLabel("Instagram", { exact: true }).fill("https://www.instagram.com/Loja.Rival/");
  await page.getByRole("button", { name: "Cadastrar" }).click();
  await expect(page).toHaveURL(/\/concorrentes\/[0-9a-f-]{36}$/);
  await expect(page.getByRole("link", { name: "@loja.rival" })).toBeVisible();
  await expect(page.getByText("conecte o Instagram do cliente na aba Redes")).toBeVisible();
  await expect(page.getByRole("link", { name: "Abrir a Biblioteca de Anúncios" })).toHaveAttribute(
    "href",
    /facebook\.com\/ads\/library\/\?.*country=BR.*q=Loja\+Rival/,
  );
  await page.getByLabel("O que o anúncio oferece").fill("Frete grátis no primeiro pedido");
  await page.getByRole("button", { name: "Registrar anúncio" }).click();
  const ad = page.getByRole("listitem").filter({ hasText: "Frete grátis no primeiro pedido" });
  await expect(ad).toBeVisible();
  await ad.getByRole("button", { name: "Saiu do ar" }).click();
  await expect(ad).toContainText("fora do ar em");
  await sound(page);
});
