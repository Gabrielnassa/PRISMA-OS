import { expect, test, type Page } from "@playwright/test";
import { login } from "./helpers";

/** Envia sem rede: a tela fica, o erro aparece e o campo guarda o texto. Com a rede de volta, salva. */
async function keepsText(page: Page, field: ReturnType<Page["getByLabel"]>, button: string) {
  const text = await field.inputValue();
  expect(text).not.toBe("");
  await page.context().setOffline(true);
  await page.getByRole("button", { name: button, exact: true }).first().click();
  await expect(page.getByRole("alert").filter({ hasText: "Sem resposta do servidor" }).first()).toBeVisible();
  await expect(field).toHaveValue(text);
  await expect(page.getByText("Algo deu errado")).toHaveCount(0);
  await page.context().setOffline(false);
}

test("internet cai na hora de salvar: nada do que foi digitado se perde", async ({ page }) => {
  await page.goto("/login");
  await page.getByLabel("E-mail").fill("alguem@exemplo.com");
  await page.getByLabel("Senha").fill("qualquer-senha-1");
  await keepsText(page, page.getByLabel("E-mail"), "Entrar");

  await login(page);
  await page.goto("/clientes");
  await page.getByLabel("Nome do cliente").fill("Cliente sem sinal");
  await keepsText(page, page.getByLabel("Nome do cliente"), "Cadastrar cliente");
  // A hospedagem responde no lugar do site (502 em texto puro, 500 vazio).
  for (const answer of [
    { status: 502, contentType: "text/plain", body: "Bad Gateway" },
    { status: 500, contentType: "text/plain", body: "" },
  ]) {
    await page.reload();
    await page.getByLabel("Nome do cliente").fill("Cliente sem sinal");
    await page.route("**/clientes", (r) => (r.request().method() === "POST" ? r.fulfill(answer) : r.continue()));
    await page.getByRole("button", { name: "Cadastrar cliente" }).click();
    await expect(page.getByRole("alert").filter({ hasText: "Sem resposta do servidor" }).first()).toBeVisible();
    await expect(page.getByLabel("Nome do cliente")).toHaveValue("Cliente sem sinal");
    await page.unroute("**/clientes");
  }
  await page.getByRole("button", { name: "Cadastrar cliente" }).click();
  await expect(page).toHaveURL(/\/clientes\/[0-9a-f-]+\?aba=marca/);
  const id = page.url().match(/clientes\/([0-9a-f-]+)/)![1];

  // Perfil da marca: formulário com aviso rápido.
  const tone = page.locator("main form textarea").first();
  await tone.fill("Fala direta, sem gíria.");
  await keepsText(page, tone, "Salvar perfil da marca");

  // Criar peça: o formulário mais longo.
  await page.goto(`/criar?cliente=${id}`);
  await page.getByLabel("Título").first().fill("Peça no metrô");
  const briefing = page.locator("main textarea").first();
  await briefing.fill("Briefing comprido que ninguém quer digitar de novo.");
  await page.context().setOffline(true);
  await page.getByRole("button", { name: "Montar manualmente" }).click();
  await expect(page.getByText("Sem resposta do servidor").first()).toBeVisible();
  await expect(briefing).toHaveValue("Briefing comprido que ninguém quer digitar de novo.");
  await page.context().setOffline(false);

  // Criativo escrito à mão.
  await page.goto(`/criativos/novo?cliente=${id}&modo=escrever`);
  const copy = page.getByLabel("Texto principal");
  await copy.fill("Anúncio escrito dentro do elevador.");
  await page.getByLabel("Nome do criativo").fill("Elevador");
  await page.getByLabel("Título").fill("Sem sinal");
  await page.getByLabel("O que a imagem mostra").fill("Pessoa no elevador");
  await page.context().setOffline(true);
  await page.locator("main button[type=submit]").last().click();
  await expect(page.getByText("Sem resposta do servidor").first()).toBeVisible();
  await expect(copy).toHaveValue("Anúncio escrito dentro do elevador.");
  await page.context().setOffline(false);

  // Quem responde a pesquisa não conhece o PRISMA: a resposta também fica na tela.
  await page.goto(`/resultados/nps?cliente=${id}`);
  await page.getByLabel("Nome interno").fill("Compradores");
  await page.getByRole("button", { name: "Criar link" }).click();
  await page.goto((await page.locator("output").textContent())!.trim());
  await page.getByText("9", { exact: true }).click();
  const why = page.getByLabel(/O que pesou/);
  await why.fill("Atendimento rápido");
  await keepsText(page, why, "Enviar resposta");
  await page.getByRole("button", { name: "Enviar resposta" }).click();
  await expect(page.getByRole("heading", { name: "Resposta registrada" })).toBeVisible();
});
