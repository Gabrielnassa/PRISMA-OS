import { expect, test } from "@playwright/test";
import { login } from "./helpers";

/**
 * Consultor: observações por regra no painel de qualquer tela e na página,
 * pergunta, análise da equipe e conversa nova. No build de produção a
 * demonstração é bloqueada: sobram as regras e o aviso para conectar uma IA.
 */
const prod = process.env.E2E_PROD === "1";

test("consultor: o que está bom e ruim, pergunta e análise da equipe", async ({ page }) => {
  await login(page);
  await page.goto("/clientes");
  await page.getByLabel("Nome do cliente").fill("Cliente do Consultor");
  await page.getByRole("button", { name: "Cadastrar cliente" }).click();
  await expect(page).toHaveURL(/\/clientes\/[0-9a-f-]{36}/);

  // O painel abre sobre a tela do cliente e já sabe de quem falar.
  await page.getByRole("button", { name: "O que melhorar?" }).click();
  const panel = page.getByRole("dialog", { name: "Consultor" });
  await expect(panel.getByRole("heading", { name: /Cliente do Consultor/ })).toBeVisible();
  await expect(
    panel
      .getByRole("region", { name: "Dá para melhorar" })
      .or(panel.getByRole("region", { name: "Ruim" }))
      .first(),
  ).toBeVisible();
  await panel.getByRole("link", { name: "Abrir em tela cheia" }).click();
  await expect(page).toHaveURL(/\/consultor\?cliente=/);
  await expect(panel).toBeHidden();
  await expect(page.getByRole("heading", { level: 1, name: "Cliente do Consultor" })).toBeVisible();

  const talk = page.getByRole("region", { name: "Conversa com o Consultor" });
  if (prod) {
    await expect(talk.getByText("Nenhuma IA conectada")).toBeVisible();
    await expect(talk.getByLabel("Pergunta para o Consultor")).toHaveCount(0);
  } else {
    await talk.getByLabel("Pergunta para o Consultor").fill("O que eu faço primeiro?");
    await talk.getByRole("button", { name: "Perguntar" }).click();
    await expect(talk.getByRole("article", { name: "Consultor" })).toContainText("Modo de demonstração");
    await expect(talk.getByLabel("Pergunta para o Consultor")).toHaveValue("");

    await talk.getByRole("button", { name: "Pedir análise da equipe" }).click();
    const report = talk.getByRole("article", { name: "Análise da equipe" });
    await expect(report).toBeVisible();
    await expect(report.getByText("Tráfego pago ficou de fora.", { exact: false })).toBeVisible();

    await talk.getByRole("button", { name: "Nova conversa" }).click();
    await expect(talk.getByRole("article")).toHaveCount(0);
  }

  // Todos os clientes, com o primeiro passo de cada um.
  await page.goto("/consultor");
  await expect(page.getByRole("row").filter({ hasText: "Cliente do Consultor" })).toBeVisible();

  // Numa tela sem cliente, o painel pergunta de qual falar.
  await page.goto("/calendario");
  await page.getByRole("button", { name: "O que melhorar?" }).click();
  await panel.getByRole("button", { name: /Cliente do Consultor/ }).click();
  await expect(panel.getByRole("heading", { name: /Cliente do Consultor/ })).toBeVisible();
});
