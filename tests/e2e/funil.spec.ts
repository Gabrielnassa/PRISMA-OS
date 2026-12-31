import http from "node:http";
import type { AddressInfo } from "node:net";
import { expect, test } from "@playwright/test";
import { login } from "./helpers";

/**
 * Do anúncio ao resultado: página de destino ligada com o código que a tela
 * entrega, lead recebido de outro site, etapa, números do mês e NPS público.
 */
test("lead da página de destino, etapa, resultados do mês e NPS", async ({ page, browser }) => {
  await login(page);
  await page.goto("/clientes");
  await page.getByLabel("Nome do cliente").fill("Ateliê Funil");
  await page.getByRole("button", { name: "Cadastrar cliente" }).click();
  await expect(page).toHaveURL(/\/clientes\/[0-9a-f-]+\?aba=marca/);
  const clientUrl = page.url().split("?")[0]!;
  const clientId = clientUrl.split("/").pop()!;

  // Página de destino: o endereço aparece uma vez, com o código para colar.
  // O site do cliente é outra origem, servida de verdade (outra porta).
  let html = "";
  const site = http.createServer((_req, res) => {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(`<!doctype html><title>Oferta</title><body>${html}</body>`);
  });
  await new Promise<void>((done) => site.listen(0, "localhost", done));
  const LP = `http://localhost:${(site.address() as AddressInfo).port}/oferta`;
  await page.goto(`/leads/paginas/nova?cliente=${clientId}`);
  await page.getByLabel("Nome").fill("Oferta de teste");
  await page.getByLabel("Endereço da página").fill(LP);
  await page.getByLabel("Texto do botão (CTA)").fill("Quero um orçamento");
  await page.getByRole("button", { name: "Criar página" }).click();
  const form = await page.locator('pre[aria-label="Formulário pronto"]').textContent();
  const script = await page.locator('pre[aria-label="Contagem de visitas"]').textContent();

  // A página recebe o código colado como veio da tela.
  html = `${form}${script}`;
  const visitor = await (await browser.newContext()).newPage();
  const visited = visitor.waitForResponse((r) => r.url().endsWith("/visita") && r.request().method() === "POST");
  await visitor.goto(`${LP}?utm_source=facebook&utm_medium=cpc&utm_campaign=teste`);
  expect((await visited).status()).toBe(204);
  await visitor.getByLabel("Nome").fill("Joana Teste");
  await visitor.getByLabel("E-mail").fill("joana@exemplo.com");
  await visitor.getByRole("checkbox").check();
  await visitor.getByRole("button", { name: "Quero um orçamento" }).click();
  await expect(visitor.getByText("Recebemos seus dados")).toBeVisible();
  site.close();

  await page.getByRole("link", { name: "Ir para a página" }).click();
  await expect(page.getByRole("row", { name: /Quero um orçamento · atual/ })).toContainText("100,0%");

  // Lead na lista, com origem lida do UTM; mudar de etapa só depois de confirmar.
  await page.goto(`/leads?cliente=${clientId}`);
  const row = page.getByRole("row", { name: /Joana Teste/ });
  await expect(row).toContainText("Anúncio na Meta");
  await row.getByLabel("Etapa de Joana Teste").selectOption("cliente");
  await row.getByRole("button", { name: "Mover" }).click();
  await expect(page.getByText("Movido para Cliente.")).toBeVisible();
  await page.getByRole("link", { name: "Joana Teste" }).click();
  await expect(page.getByText("Lead → Cliente")).toBeVisible();
  await expect(page.getByText("Aceite marcado no formulário da página.")).toBeVisible();

  // Números do mês: o que falta aparece; o que dá para calcular, sai.
  await page.goto(`${clientUrl}?aba=resultados`);
  const metrics = page.getByRole("region", { name: "Métricas mês a mês" });
  await page.getByLabel("Investimento (R$)").fill("1.000,00");
  await page.getByLabel("Receita dos anúncios (R$)").fill("4000");
  await page.getByLabel("Receita total (R$)").fill("5000");
  await page.getByRole("button", { name: "Salvar números" }).click();
  await expect(page.getByText("Números do mês salvos.")).toBeVisible();
  await expect(metrics.getByRole("row", { name: /^ROAS/ })).toContainText("4,0x");
  await expect(metrics.getByRole("row", { name: /^CPL/ })).toContainText("R$ 1.000");
  await expect(metrics.getByRole("row", { name: /^CAC/ })).toContainText("Falta informar");

  // Definição do termo pelo teclado; Esc fecha.
  const term = metrics.getByRole("button", { name: "CAC", exact: true });
  await term.focus();
  await expect(page.getByRole("tooltip").filter({ hasText: "Custo de aquisição de cliente" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("tooltip")).toHaveCount(0);

  // NPS: a pessoa responde sem login, uma vez por navegador.
  await page.goto(`/resultados/nps?cliente=${clientId}`);
  await page.getByLabel("Nome interno").fill("Compradores");
  await page.getByRole("button", { name: "Criar link" }).click();
  const url = (await page.locator("output").textContent())!.trim();
  await visitor.goto(url);
  await visitor.getByText("9", { exact: true }).click();
  await visitor.getByLabel(/O que pesou/).fill("Atendimento rápido");
  await visitor.getByRole("button", { name: "Enviar resposta" }).click();
  await expect(visitor.getByRole("heading", { name: "Resposta registrada" })).toBeVisible();
  await visitor.reload();
  await expect(visitor.getByRole("heading", { name: "Resposta registrada" })).toBeVisible();
  await visitor.context().close();
  await page.reload();
  await expect(page.getByRole("row", { name: /Atendimento rápido/ })).toContainText("Promotor");

  // LGPD: excluir o lead tira os dados da lista.
  await page.goto(`/leads?cliente=${clientId}`);
  await page.getByRole("link", { name: "Joana Teste" }).click();
  await page.getByRole("button", { name: "Excluir", exact: true }).click();
  await page.getByRole("dialog", { name: "Confirmação" }).getByRole("button", { name: "Excluir" }).click();
  await expect(page).toHaveURL(/\/leads\?excluido=1/);
  await expect(page.getByText("Joana Teste")).toHaveCount(0);
});
