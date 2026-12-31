import { describe, expect, it } from "vitest";
import {
  changeOf,
  isBrandQuery,
  pagePath,
  seoOpportunities,
  siteName,
  type SeoRow,
} from "../../src/lib/seo/opportunities";
import { searchConsoleError } from "../../src/server/integrations/search-console";

const row = (value: string, over: Partial<SeoRow> = {}): SeoRow => ({
  value,
  clicks: 10,
  impressions: 200,
  position: 2,
  prevClicks: 10,
  prevImpressions: 200,
  prevPosition: 2,
  pages: [],
  ...over,
});
const page = (path: string, impressions: number) => ({ url: `https://site.test${path}`, clicks: 0, impressions });

describe("oportunidades de SEO", () => {
  it("cada busca entra num grupo só, com o número que sustenta", () => {
    const queries = [
      row("exame a", { clicks: 40, position: 2 }),
      row("exame b", { clicks: 40, position: 3 }),
      row("exame c", { clicks: 2, position: 1.5 }),
      row("check-up preço", { position: 7.2, impressions: 900, clicks: 12, pages: [page("/check-up", 900)] }),
      row("dor nas costas", { position: 28, impressions: 400, clicks: 0 }),
      row("consulta online", { position: 6, impressions: 300, pages: [page("/a", 180), page("/b", 120)] }),
      row("pouca busca", { position: 8, impressions: 49 }),
    ];
    const found = seoOpportunities(queries, [], "Clínica Bem Viver");
    expect(found.map((o) => [o.kind, o.subject])).toEqual([
      ["low_ctr", "exame c"],
      ["climb", "check-up preço"],
      ["split", "consulta online"],
      ["content", "dor nas costas"],
    ]);
    expect(found[0]!.reason).toBe(
      "Posição 1,5, 200 aparições e CTR de 1,0%. O normal do site nessas posições é 13,7%.",
    );
    expect(found[1]).toMatchObject({
      page: "https://site.test/check-up",
      reason: "Posição 7,2, com 900 aparições e 12 cliques.",
    });
    expect(found[2]!.reason).toContain("/a e /b dividem 300 aparições");
  });

  it("a busca pelo nome do cliente não vira oportunidade nem conta no CTR normal", () => {
    expect(isBrandQuery("clinica bemviver telefone", "Clínica Bem Viver")).toBe(true);
    expect(isBrandQuery("clínica perto de mim", "Clínica Bem Viver")).toBe(false);
    expect(isBrandQuery("qualquer busca", "Oi")).toBe(false);
    expect(
      seoOpportunities([row("clínica bem viver", { position: 9, impressions: 5000 })], [], "Clínica Bem Viver"),
    ).toEqual([]);
  });

  it("queda de página só com base suficiente, e diz o que caiu junto", () => {
    const pages = [
      row("https://site.test/blog/pele", { clicks: 30, prevClicks: 80, position: 9, prevPosition: 4 }),
      row("https://site.test/blog/dente", { clicks: 20, prevClicks: 60, impressions: 100, prevImpressions: 900 }),
      row("https://site.test/novo", { clicks: 0, prevClicks: 9 }),
      row("https://site.test/estavel", { clicks: 75, prevClicks: 100 }),
    ];
    expect(seoOpportunities([], pages, "Cliente")).toEqual([
      expect.objectContaining({
        subject: "/blog/pele",
        reason: "De 80 para 30 cliques; a posição foi de 4,0 para 9,0.",
      }),
      expect.objectContaining({
        subject: "/blog/dente",
        reason: "De 60 para 20 cliques; as aparições caíram de 900 para 100.",
      }),
    ]);
  });

  it("nomes de site, caminhos e variação", () => {
    expect(siteName("sc-domain:exemplo.com.br")).toBe("exemplo.com.br");
    expect(siteName("https://www.exemplo.com.br/")).toBe("www.exemplo.com.br");
    expect(pagePath("https://exemplo.com.br/saúde?x=1")).toBe("/saúde?x=1");
    expect(pagePath("não é endereço")).toBe("não é endereço");
    expect(changeOf(5, 0)).toBeNull();
    expect(changeOf(5, 10)).toBe(-0.5);
  });
});

describe("erros do Search Console", () => {
  it("dizem o que fazer e se vale tentar de novo", () => {
    expect(searchConsoleError(401, {})).toMatchObject({ code: "token_invalid", retryable: false });
    expect(searchConsoleError(403, { error: { errors: [{ reason: "accessNotConfigured" }] } })).toMatchObject({
      code: "api_disabled",
    });
    expect(searchConsoleError(403, { error: { errors: [{ reason: "quotaExceeded" }] } })).toMatchObject({
      code: "rate_limit",
      retryable: true,
    });
    expect(searchConsoleError(403, { error: { errors: [{ reason: "forbidden" }] } })).toMatchObject({
      code: "permission",
    });
    expect(searchConsoleError(503, {})).toMatchObject({ retryable: true });
  });
});
