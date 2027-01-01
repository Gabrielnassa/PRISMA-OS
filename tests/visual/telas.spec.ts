import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

/**
 * Todas as telas, com os dados de demonstração. Datas e tempos
 * relativos (que mudam a cada dia) ficam mascarados; o resto precisa bater
 * com a referência. Para atualizar as referências: npm run capturas.
 */
const DEMO = { email: "demo@prisma.local", password: "demonstracao-123" };

const MESES = "janeiro|fevereiro|março|abril|maio|junho|julho|agosto|setembro|outubro|novembro|dezembro";

function dynamic(page: Page) {
  return [
    page.getByText(/\d{2}\/\d{2}\/\d{4}/),
    page.getByText(/^(agora|ontem|há \d+ (min|h|dias))$/),
    page.getByText(/^(até|para) \d{2}\/\d{2}/),
    page.getByText(new RegExp(`(feira|sábado|domingo), \\d+ de (${MESES})`, "i")),
    page.getByText(new RegExp(`^(relatório de )?(${MESES}) de \\d{4}$`, "i")),
    page.locator("[data-calendario]"),
    page.locator("[data-dia]"),
  ];
}

async function login(page: Page) {
  await page.goto("/login");
  await page.getByLabel("E-mail").fill(DEMO.email);
  await page.getByLabel("Senha").fill(DEMO.password);
  await page.getByRole("button", { name: "Entrar" }).click();
  await expect(page).toHaveURL(/\/$/);
}

async function snap(page: Page, name: string) {
  await page.waitForLoadState("networkidle");
  // Textos que dependem da máquina (caminho da pasta de arquivos, tempo de resposta do banco)
  // mudam a quebra de linha: viram um texto fixo antes da foto.
  await page
    .locator("[data-ambiente]")
    .evaluateAll((els) => els.forEach((e) => (e.textContent = "Detalhe do ambiente")));
  // Dígitos de largura fixa: sem isso, a hora do dia muda a largura de uma data e, no celular, a
  // quebra de linha (e a altura da página) muda junto. As máscaras cobrem o texto, não o layout.
  // A grade do calendário tem 4 a 6 semanas conforme o mês: altura fixa, já que o conteúdo fica mascarado.
  // O mesmo vale para o que muda com o dia: lista "Precisa de você" e anúncios e leads do mês.
  await page.addStyleTag({
    content:
      "nextjs-portal{display:none!important} *{transition:none!important;font-variant-numeric:tabular-nums!important} [data-calendario]{height:900px!important;overflow:hidden!important} [data-dia]{height:400px!important;overflow:hidden!important}",
  });
  await expect(page).toHaveScreenshot(`${name}.png`, { fullPage: true, mask: dynamic(page) });
}

/** O cliente abre estas páginas no aparelho dele: no tema claro ou escuro, o texto precisa ser legível. */
async function readable(page: Page) {
  const { violations } = await new AxeBuilder({ page }).withRules(["color-contrast"]).exclude("img").analyze();
  expect(violations.flatMap((v) => v.nodes.map((n) => n.target.join(" ")))).toEqual([]);
}

test("login", async ({ page }) => {
  await page.goto("/login");
  await snap(page, "01-login");
  await page.goto("/recuperar");
  await snap(page, "01b-recuperar");
});

test.describe("páginas do cliente", () => {
  test("aprovar", async ({ page }) => {
    await page.goto(process.env.CAPTURA_APROVAR!);
    await snap(page, "30-aprovar");
    await readable(page);
  });

  test("relatório", async ({ page }) => {
    await page.goto(process.env.CAPTURA_RELATORIO!);
    await snap(page, "31-relatorio");
    await readable(page);
  });
});

async function openClient(page: Page) {
  await page.goto("/clientes");
  await page.getByRole("link", { name: "Coli Loterias" }).first().click();
  await expect(page.getByRole("heading", { name: "Coli Loterias" })).toBeVisible();
  return page.url();
}

test.describe("telas com login", () => {
  test.beforeEach(async ({ page }) => login(page));

  test("início", async ({ page }) => snap(page, "02-inicio"));

  test("clientes", async ({ page }) => {
    await page.goto("/clientes");
    await snap(page, "03-clientes");
  });

  test("cliente", async ({ page }) => {
    await openClient(page);
    await snap(page, "04-cliente");
  });

  for (const [aba, nome] of [
    ["marca", "11-cliente-marca"],
    ["editorial", "12-cliente-editorial"],
    ["memoria", "13-cliente-memoria"],
    ["arquivos", "14-cliente-arquivos"],
    ["redes", "15-cliente-redes"],
    ["conteudos", "16-cliente-conteudos"],
  ] as const) {
    test(`cliente: ${aba}`, async ({ page }) => {
      const url = await openClient(page);
      await page.goto(`${url.split("?")[0]}?aba=${aba}`);
      await snap(page, nome);
    });
  }

  test("relatório do mês (equipe)", async ({ page }) => {
    await openClient(page);
    await page
      .getByRole("link", { name: /relatório/i })
      .first()
      .click();
    await expect(page).toHaveURL(/\/relatorios\//);
    await snap(page, "17-relatorio-equipe");
  });

  test("conteúdos", async ({ page }) => {
    await page.goto("/conteudos");
    await snap(page, "05-conteudos");
  });

  test("peça", async ({ page }) => {
    await page.goto("/conteudos?status=approved");
    await page.locator("main a[href^='/conteudos/']:visible").first().click();
    await expect(page).toHaveURL(/\/conteudos\/[0-9a-f-]+$/);
    await snap(page, "06-peca");
  });

  test("aprovações", async ({ page }) => {
    await page.goto("/aprovacoes");
    await snap(page, "07-aprovacoes");
  });

  test("calendário", async ({ page }) => {
    await page.goto("/calendario");
    await snap(page, "08-calendario");
  });

  test("publicações", async ({ page }) => {
    await page.goto("/publicacoes");
    await snap(page, "09-publicacoes");
  });

  test("integrações", async ({ page }) => {
    await page.goto("/integracoes");
    await snap(page, "10-integracoes");
  });

  test("criativo", async ({ page }) => {
    await page.goto("/criativos?situacao=draft");
    await page.locator("main a[href^='/criativos/']").filter({ hasText: "Dúvida mais comum" }).click();
    await expect(page).toHaveURL(/\/criativos\/[0-9a-f-]{36}$/);
    await snap(page, "35-criativo");
  });

  for (const [rota, nome] of [
    ["/criar", "18-criar"],
    ["/criativos", "34-criativos"],
    ["/criativos/novo", "36-criativos-novos"],
    ["/criativos/novo?modo=escrever", "36b-criativo-escrever"],
    ["/parcerias/nova", "37-parceria-nova"],
    ["/concorrentes", "38-concorrentes"],
    ["/financeiro/contratos", "39-contratos"],
    ["/financeiro/propostas", "42-propostas"],
    ["/financeiro/propostas/nova", "43-proposta-nova"],
    ["/midia", "19-midia"],
    ["/templates", "20-layouts"],
    ["/skills", "21-skills"],
    ["/skills/nova", "22-skill-nova"],
    ["/custos", "23-custos"],
    ["/usuarios", "24-equipe"],
    ["/historico", "25-historico"],
    ["/integracoes/assistentes", "32-assistentes"],
    ["/configuracoes", "26-configuracoes"],
    ["/avisos", "27-avisos"],
    ["/glossario", "33-glossario"],
  ] as const) {
    test(rota, async ({ page }) => {
      await page.goto(rota);
      await snap(page, nome);
    });
  }
});
