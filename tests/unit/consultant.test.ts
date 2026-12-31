import { describe, expect, it } from "vitest";
import { assessClient, median, openingLine, type ClientFacts } from "../../src/lib/consultant/findings";

const base: ClientFacts = {
  clientId: "c1",
  today: "2027-01-15",
  brand: { percent: 100, missing: [] },
  package: 12,
  month: { produced: 6, approved: 6, plan: "approved" },
  waiting: [],
  failedPieces: [],
  publications: { failed: 0, scheduled: 2, lastPublished: "2027-01-14", connected: true },
  posts: [],
  campaigns: null,
  seo: null,
  partners: null,
  funnel: null,
};
const run = (over: Partial<ClientFacts> = {}) => assessClient({ ...base, ...over });
const find = (id: string, over: Partial<ClientFacts> = {}) => run(over).find((f) => f.id === id);
const posts = (...values: number[]) =>
  values.map((interactions, i) => ({ id: `p${i}`, title: `Post ${i}`, format: "post", interactions, reach: null }));

describe("busca e parcerias no Consultor", () => {
  it("queda de cliques vira ponto ruim; poucos cliques não viram nada", () => {
    expect(find("seo-drop", { seo: { clicks: 50, before: 100, opportunities: [] } })).toMatchObject({
      tone: "ruim",
      title: "Cliques da busca caíram 50%",
      href: "/seo/c1",
    });
    expect(find("seo-drop", { seo: { clicks: 75, before: 100, opportunities: [] } })?.tone).toBe("melhorar");
    expect(find("seo-up", { seo: { clicks: 130, before: 100, opportunities: [] } })?.tone).toBe("bom");
    expect(find("seo-drop", { seo: { clicks: 1, before: 19, opportunities: [] } })).toBeUndefined();
  });

  it("autorização vencida ou ausente é ponto ruim, com o link da pessoa", () => {
    const none = { open: 0, expired: [], expiring: [], unauthorized: [], overdue: [] };
    const who = { partnerId: "p1", name: "Marina" };
    expect(
      find("rights-expired", { partners: { ...none, expired: [{ ...who, endsOn: "2027-01-10", ads: true }] } }),
    ).toMatchObject({
      tone: "ruim",
      title: "1 autorização de uso vencida",
      detail: "“Marina”. Inclui uso em anúncios.",
      href: "/parcerias/p1",
    });
    // Vem antes de qualquer outro ponto ruim.
    const worst = run({ brand: { percent: 10, missing: ["tom"] }, partners: { ...none, unauthorized: [who] } });
    expect(worst.slice(0, 2).map((f) => f.id)).toEqual(["rights-missing", "brand"]);
    expect(find("rights-missing", { partners: { ...none, unauthorized: [who] } })?.tone).toBe("ruim");
    expect(
      find("rights-expiring", {
        partners: {
          ...none,
          expiring: [
            { ...who, endsOn: "2027-02-01" },
            { partnerId: "p2", name: "Rui", endsOn: "2027-02-05" },
          ],
        },
      }),
    ).toMatchObject({ detail: "“Marina”, “Rui”. A primeira vence em 01/02/2027.", href: "/parcerias?cliente=c1" });
    expect(run({ partners: none }).some((f) => f.area === "parcerias")).toBe(false);
  });
});

describe("avaliação do Consultor sem IA", () => {
  it("cliente em dia só tem pontos bons", () => {
    const f = run();
    expect(f.map((x) => [x.id, x.tone])).toEqual([
      ["pace", "bom"],
      ["scheduled", "bom"],
    ]);
    expect(openingLine("Padaria", f)).toBe("Padaria está em dia.");
    expect(openingLine("Padaria", [])).toMatch(/não há dados/);
  });

  it("ritmo: compara com o dia do mês e aponta se falta criar ou aprovar", () => {
    // Dia 15 de 31, pacote de 12: o ritmo pede 5.
    expect(find("pace", { month: { produced: 5, approved: 5, plan: "approved" } })?.tone).toBe("bom");
    expect(find("pace", { month: { produced: 4, approved: 4, plan: "approved" } })?.tone).toBe("melhorar");
    const late = find("pace", { month: { produced: 5, approved: 1, plan: "approved" } });
    expect(late).toMatchObject({ tone: "ruim", href: "/aprovacoes" });
    expect(late?.detail).toContain("pede 5");
    expect(find("pace", { month: { produced: 1, approved: 1, plan: "approved" } })?.action).toMatch(/Crie/);
    expect(find("pace", { month: { produced: 12, approved: 12, plan: "approved" } })?.title).toBe(
      "Pacote do mês entregue",
    );
    // No primeiro dia do mês ninguém está atrasado nem adiantado.
    expect(
      find("pace", { today: "2027-01-01", month: { produced: 0, approved: 0, plan: "approved" } }),
    ).toBeUndefined();
  });

  it("linha editorial: tolera os primeiros dias do mês", () => {
    const month = { produced: 0, approved: 0, plan: "none" as const };
    expect(find("plan", { today: "2027-01-05", month })?.tone).toBe("melhorar");
    expect(find("plan", { today: "2027-01-06", month })?.tone).toBe("ruim");
  });

  it("aprovações: só conta a partir de 3 dias e nomeia as mais antigas", () => {
    const w = (days: number) => ({ id: `w${days}`, title: `Peça ${days}`, days });
    expect(find("waiting", { waiting: [w(2)] })).toBeUndefined();
    expect(find("waiting", { waiting: [w(2), w(3)] })).toMatchObject({
      tone: "melhorar",
      title: "1 peça parada esperando aprovação",
    });
    const many = find("waiting", { waiting: [w(3), w(4), w(5), w(6)] });
    expect(many?.tone).toBe("ruim");
    expect(many?.detail).toBe("“Peça 6”, “Peça 5”, “Peça 4” e mais 1. A mais antiga espera há 6 dias.");
  });

  it("perfil parado: só cobra quem tem rede ligada e nada agendado", () => {
    const pub = { failed: 0, scheduled: 0, lastPublished: "2027-01-08", connected: true };
    expect(find("silent", { publications: pub })).toMatchObject({ tone: "melhorar", title: "Perfil parado há 7 dias" });
    expect(find("silent", { publications: { ...pub, lastPublished: "2027-01-01" } })?.tone).toBe("ruim");
    expect(find("silent", { publications: { ...pub, scheduled: 1 } })).toBeUndefined();
    expect(find("silent", { publications: { ...pub, connected: false } })).toBeUndefined();
  });

  it("criativo: usa a mediana do próprio cliente e exige 5 posts", () => {
    expect(median([1, 9, 5])).toBe(5);
    expect(median([1, 3])).toBe(2);
    expect(median([])).toBeNull();
    expect(find("best-post", { posts: posts(100, 10, 10, 10) })).toBeUndefined();
    const over = { posts: posts(100, 20, 20, 20, 5) };
    expect(find("best-post", over)?.detail).toContain("5 vezes a mediana");
    expect(find("weak-posts", over)).toMatchObject({ tone: "melhorar", href: "/conteudos/p4" });
    expect(run({ posts: posts(0, 0, 0, 0, 0) }).some((f) => f.area === "criativo")).toBe(false);
  });

  it("campanhas e funil entram com o veredito e os números deles", () => {
    const c = (id: string, verdict: "boa" | "ruim" | "atencao" | "sem_dados") => ({
      id,
      name: `Campanha ${id}`,
      verdict,
      summary: "Custo 40% acima da meta.",
      recommendation: "Trocar o criativo.",
    });
    const f = run({
      campaigns: [c("a", "boa"), c("b", "ruim"), c("c", "sem_dados"), c("d", "atencao")],
      funnel: { open: 10, stale: 5, leads30d: 12, customers30d: 1 },
    });
    expect(f.map((x) => x.id)).toEqual([
      "campaign-b",
      "stale-leads",
      "campaign-d",
      "pace",
      "scheduled",
      "campaigns-good",
      "customers",
    ]);
    expect(openingLine("Loja", f)).toBe(
      "Loja: 2 pontos ruins, 1 melhoria e 4 pontos bons. Comece por: Anúncios: Campanha b.",
    );
  });
});
