import { expect, test } from "@playwright/test";
import { login } from "./helpers";

/**
 * Chaves das IAs e escolha por tarefa em Integrações. O ambiente E2E roda em
 * demonstração (no build de produção ela é bloqueada e a IA fica desligada):
 * nenhuma IA é chamada, só o que o sistema guarda e mostra.
 */
const prod = process.env.E2E_PROD === "1";

test("IAs: conectar, escolher por tarefa e remover a chave", async ({ page }) => {
  const key = "AIzaSyTeste-e2e-chave-ficticia-0000wxyz";
  await login(page);
  await page.goto("/integracoes");
  await expect(page.getByText(prod ? "IA desligada" : "Modo de demonstração").first()).toBeVisible();
  await expect(page.getByText("Conecte uma IA para escolher quem faz cada tarefa.")).toBeVisible();

  const card = (name: string) =>
    page.locator("section").filter({ has: page.getByRole("heading", { name, exact: true }) });
  const gemini = card("Gemini da Google");
  // O aviso sobre dados de clientes aparece antes de conectar.
  await expect(gemini.getByText(/plano gratuito/i).first()).toBeVisible();
  await gemini.getByText("Conectar o Gemini").click();
  await expect(gemini.getByRole("link", { name: "Abrir a página de chaves" })).toHaveAttribute("href", /^https:\/\//);
  await gemini.getByLabel("Chave da API do Gemini").fill(key);
  await gemini.getByRole("button", { name: "Salvar" }).click();
  await expect(gemini.getByText("Chave salva, ainda sem teste")).toBeVisible();
  await expect(gemini.getByText("••••wxyz").first()).toBeVisible();

  const claude = card("Claude da Anthropic");
  await claude.getByText("Conectar o Claude").click();
  await claude.getByLabel("Chave da API do Claude").fill("sk-ant-teste-e2e-chave-ficticia-0000abcd");
  await claude.getByRole("button", { name: "Salvar" }).click();
  await expect(claude.getByText("Chave salva, ainda sem teste")).toBeVisible();

  // A chave não volta para o navegador, nem no HTML nem nos dados da página.
  const html = await (await page.request.get("/integracoes")).text();
  expect(html).not.toContain(key);
  expect(html).not.toContain("chave-ficticia");

  // Gemini nas pautas, com o Claude de reserva.
  const row = page.getByRole("row").filter({ has: page.locator('input[value="planner.ideas"]') });
  await row.getByLabel(/^IA principal/).selectOption("gemini:");
  await row.getByLabel(/^IA reserva/).selectOption("anthropic:");
  await row.getByRole("button", { name: /^Salvar/ }).click();
  await expect(page.getByRole("status").filter({ hasText: /salv/i }).first()).toBeVisible();
  await page.reload();
  await expect(row.getByLabel(/^IA principal/)).toHaveValue("gemini:");
  await expect(row.getByLabel(/^IA reserva/)).toHaveValue("anthropic:");

  // Sem a chave do Gemini, a linha avisa quem atende.
  await gemini.getByRole("button", { name: "Remover chave" }).click();
  await page.getByRole("dialog", { name: "Confirmação" }).getByRole("button", { name: "Remover chave" }).click();
  await expect(gemini.getByText("Não conectado")).toBeVisible();
  await expect(row.getByText(/Gemini sem chave. Quem atende agora: Claude/)).toBeVisible();

  // A comparação exige IAs de verdade.
  await page.getByRole("link", { name: "Comparar IAs" }).click();
  await expect(page).toHaveURL(/\/comparar$/);
  await expect(page.getByText(prod ? "Nenhuma IA conectada" : "Indisponível no modo de demonstração")).toBeVisible();

  await page.goto("/historico");
  await expect(page.getByText(/chave de IA/i).first()).toBeVisible();
});
