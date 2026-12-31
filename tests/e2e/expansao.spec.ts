import { execFileSync } from "node:child_process";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { E2E_ENV } from "../../playwright.config";
import { login } from "./helpers";

/** Nos dois temas sem erro de acessibilidade e, no celular, sem rolagem horizontal. */
async function sound(page: Page) {
  for (const colorScheme of ["dark", "light"] as const) {
    await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
    const { violations } = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
      .analyze();
    expect(violations.map((v) => `${v.id}: ${v.nodes[0]!.target.join(" ")}`)).toEqual([]);
  }
  const size = page.viewportSize()!;
  await page.setViewportSize({ width: 390, height: 844 });
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth))
    .toBeLessThanOrEqual(1);
  await page.setViewportSize(size);
}

async function newClient(page: Page, name: string) {
  await page.goto("/clientes");
  await page.getByLabel("Nome do cliente").fill(name);
  await page.getByRole("button", { name: "Cadastrar cliente" }).click();
  await expect(page).toHaveURL(/\/clientes\/[0-9a-f-]+\?aba=marca/);
}

test("SEO: do primeiro passo à busca que vira pedido de conteúdo", async ({ page }) => {
  await login(page);
  await page.goto("/seo");
  await expect(page.getByText("Nenhum site ligado.")).toBeVisible();
  await expect(page.locator("main").getByRole("link", { name: "Abrir Integrações" })).toHaveAttribute(
    "href",
    "/integracoes#seo",
  );
  await newClient(page, "Clínica da Busca");
  execFileSync("npx", ["tsx", "--conditions=react-server", "tests/e2e/seed-seo.ts", "Clínica da Busca"], {
    env: { ...process.env, ...E2E_ENV },
    stdio: "inherit",
  });
  await page.goto("/seo");
  await page.getByRole("link", { name: "Clínica da Busca" }).click();
  await expect(page.getByRole("heading", { name: "O que melhorar" })).toBeVisible();
  await expect(page.getByText("Perdendo cliques")).toBeVisible();
  await expect(page.getByText("Dados de demonstração")).toBeVisible();
  await sound(page);
  await page.getByRole("link", { name: "Criar conteúdo sobre dor de cabeça constante o que fazer" }).click();
  await expect(page).toHaveURL(/\/criar\?cliente=.*busca=/);
  await expect(page.locator("main textarea").first()).toHaveValue(/dor de cabeça constante o que fazer/);
});

test("parcerias: cadastro, etapa, autorização vencida e exclusão", async ({ page }) => {
  await login(page);
  await newClient(page, "Loja das Parcerias");
  await page.goto("/parcerias");
  await page.getByRole("link", { name: "Nova parceria" }).click();
  await expect(page).toHaveURL(/\/parcerias\/nova/);
  await page.getByLabel("Cliente", { exact: true }).selectOption({ label: "Loja das Parcerias" });
  await page.getByLabel("Nome", { exact: true }).fill("Marina Exemplo");
  await page.getByLabel("Seguidores").fill("12.400");
  await page.getByLabel("E-mail").fill("não é e-mail@");
  await page.getByLabel("E-mail").evaluate((e) => e.closest("form")!.setAttribute("novalidate", ""));
  await page.getByRole("button", { name: "Cadastrar parceria" }).click();
  await expect(page.getByText("E-mail inválido.").first()).toBeVisible();
  // O que já foi digitado continua no formulário.
  await expect(page.getByLabel("Nome", { exact: true })).toHaveValue("Marina Exemplo");
  await page.getByLabel("E-mail").fill("marina@exemplo.com");
  await page.getByRole("button", { name: "Cadastrar parceria" }).click();
  await expect(page).toHaveURL(/\/parcerias\/[0-9a-f-]{36}$/);
  const url = page.url();
  await expect(page.getByLabel("Seguidores")).toHaveValue("12400");

  await page.getByLabel("Etapa de Marina Exemplo").selectOption("entregue");
  await page.getByRole("button", { name: "Mover" }).click();
  await expect(page.getByText("Movida para Entregue.")).toBeVisible();

  await page.locator("summary", { hasText: "Registrar autorização" }).click();
  await page.getByLabel("O que pode ser usado").fill("Vídeo do depoimento");
  await page.getByLabel("Começa em").fill("2026-01-01");
  await page.getByLabel("Termina em").fill("2026-06-30");
  await page.getByLabel("Onde está a prova").fill("Contrato na pasta do cliente");
  await page.getByRole("button", { name: "Registrar autorização" }).click();
  await expect(page.getByText("Marque onde pode ser usado.").first()).toBeVisible();
  await expect(page.getByLabel("O que pode ser usado")).toHaveValue("Vídeo do depoimento");
  await page.getByRole("checkbox", { name: "Anúncios" }).check();
  await page.getByRole("button", { name: "Registrar autorização" }).click();
  await expect(page.getByText("Vencida", { exact: true })).toBeVisible();
  await sound(page);

  // O Consultor cobra a autorização vencida.
  await page.goto("/consultor");
  await expect(page.getByText("1 autorização de uso vencida").first()).toBeVisible();

  await page.goto(url);
  await page.getByRole("button", { name: "O conteúdo saiu do ar" }).click();
  await page
    .getByRole("dialog", { name: "Confirmação" })
    .getByRole("button", { name: "O conteúdo saiu do ar" })
    .click();
  await expect(page.getByText("Encerrada, fora do ar")).toBeVisible();
});
