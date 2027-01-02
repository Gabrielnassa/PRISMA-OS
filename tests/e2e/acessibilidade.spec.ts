import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { login } from "./helpers";

/** Contraste, nomes de campos e botões, títulos e tabelas: regras WCAG 2.1 A e AA nas telas do dia a dia. */
const SCREENS = [
  "/",
  "/consultor",
  "/clientes",
  "/criar",
  "/calendario",
  "/conteudos",
  "/aprovacoes",
  "/publicacoes",
  "/campanhas",
  "/criativos",
  "/criativos/novo",
  "/seo",
  "/parcerias",
  "/parcerias/nova",
  "/concorrentes",
  "/financeiro",
  "/financeiro/contratos",
  "/financeiro/propostas",
  "/financeiro/propostas/nova",
  "/leads",
  "/resultados",
  "/midia",
  "/glossario",
  "/integracoes",
  "/custos",
  "/usuarios",
  "/skills",
  "/templates",
  "/avisos",
  "/comparar",
  "/historico",
  "/configuracoes",
];

for (const colorScheme of ["light", "dark"] as const)
  test(`acessibilidade das telas, tema ${colorScheme}`, async ({ page }) => {
    await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
    const problems: string[] = [];
    const check = async (path: string) => {
      await page.goto(path);
      await expect(page.locator("main")).toBeVisible();
      await page.waitForLoadState("networkidle");
      const { violations } = await new AxeBuilder({ page })
        .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
        .analyze();
      for (const v of violations)
        problems.push(
          `${path} ${v.id}: ${v.nodes
            .slice(0, 3)
            .map((n) => n.target.join(" "))
            .join(" | ")}`,
        );
    };
    await check("/login");
    await login(page);
    for (const path of SCREENS) await check(path);
    expect(problems).toEqual([]);
  });
