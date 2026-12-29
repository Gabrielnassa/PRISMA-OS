import { describe, expect, it } from "vitest";
import { parseDecimal, decimalField } from "@/lib/decimal";
import { formatPhone, maskEmail, maskPhone, normalizeEmail, normalizePhone } from "@/lib/leads/contact";
import { csvCell, decodeCsv, parseCsv, parseDate, parseLeadsCsv, toCsv, MAX_IMPORT_ROWS } from "@/lib/leads/csv";
import { formSnippet, visitSnippet } from "@/lib/leads/snippet";
import { sourceFromUtm } from "@/lib/leads/sources";
import { stageTimes } from "@/lib/leads/stages";
import { buildUtmUrl, utmValue } from "@/lib/leads/utm";
import { GLOSSARY, GLOSSARY_GROUPS, glossaryTerm, searchGlossary } from "@/lib/glossary";

const rowsOf = (csv: string) => {
  const r = parseLeadsCsv(csv, new Date("2026-12-29T12:00:00Z"));
  if (!r.ok) throw new Error(r.error);
  return r.rows;
};

describe("CSV: leitura", () => {
  it("ponto e vírgula, vírgula e tabulação, com BOM e CRLF", () => {
    for (const d of [";", ",", "\t"]) {
      const rows = parseCsv(`\ufeffNome${d}E-mail\r\nAna${d}ana@x.com\r\n`);
      expect(rows.map((r) => r.cells)).toEqual([
        ["Nome", "E-mail"],
        ["Ana", "ana@x.com"],
      ]);
    }
  });
  it("aspas com separador, aspas dobradas e quebra de linha dentro do campo; a linha do arquivo é a real", () => {
    const rows = parseCsv('Nome;Observações\n"Silva; Ana";"disse ""oi""\nligar depois"\n\nBeto;ok');
    expect(rows[1]).toEqual({ line: 2, cells: ["Silva; Ana", 'disse "oi"\nligar depois'] });
    expect(rows[2]).toEqual({ line: 5, cells: ["Beto", "ok"] });
  });
  it("o separador é o do título, não o de dentro das aspas; aceita sep= do Excel", () => {
    expect(parseCsv('"Nome, completo";Email\nAna;a@x.com')[0]!.cells).toEqual(["Nome, completo", "Email"]);
    expect(parseCsv("sep=,\nNome,Email\nAna,a@x.com")[0]).toEqual({ line: 2, cells: ["Nome", "Email"] });
  });
  it("lê arquivos do Excel em Windows-1252", () => {
    expect(decodeCsv(new Uint8Array([0x4a, 0x6f, 0xe3, 0x6f]))).toBe("João");
    expect(decodeCsv(new TextEncoder().encode("João"))).toBe("João");
  });
  it("aspas sem fechar não trava nem perde o conteúdo", () => {
    expect(parseCsv('Email\n"a@x.com')).toHaveLength(2);
  });
});

describe("CSV: conferência das linhas", () => {
  it("reconhece títulos com variações e normaliza os valores", () => {
    const [r] = rowsOf(
      "Nome Completo;EMAIL;WhatsApp;Valor;Etapa;Origem;Data\nAna;ANA@X.com ;(11) 98888-7777;R$ 1.234,56;mql;Indicação;05/12/2026 14:30",
    );
    expect(r!.errors).toEqual([]);
    expect(r!.lead).toMatchObject({
      name: "Ana",
      email: "ana@x.com",
      phone: "5511988887777",
      value: 1234.56,
      stage: "mql",
      source: "referral",
    });
    expect(r!.lead.receivedAt?.toISOString()).toBe("2026-12-05T17:30:00.000Z");
  });
  it("erros por linha, sem descartar as linhas boas", () => {
    const rows = rowsOf(
      [
        "nome,email,telefone,valor,etapa,data",
        "A,a@x.com,,10,lead,",
        "B,sem-arroba,,,,",
        "C,,123,,,",
        "D,,,,,",
        "E,A@x.com,,,,",
        "F,f@x.com,,abc,inventada,31/02/2026",
        "G,g@x.com,,,,01/01/2090",
      ].join("\n"),
    );
    expect(rows.map((r) => [r.line, r.errors])).toEqual([
      [2, []],
      [3, ["E-mail inválido"]],
      [4, ["Telefone inválido (use DDD e número)"]],
      [5, ["Falta e-mail ou telefone"]],
      [6, ["E-mail repetido (linha 2)"]],
      [7, ["Etapa desconhecida", "Valor inválido", "Data de recebimento inválida (use dia/mês/ano)"]],
      [8, ["Data de recebimento inválida (use dia/mês/ano)"]],
    ]);
  });
  it("recusa arquivo sem títulos úteis, vazio ou grande demais", () => {
    expect(parseLeadsCsv("")).toMatchObject({ ok: false });
    expect(parseLeadsCsv("a;b\n1;2")).toMatchObject({ ok: false });
    expect(parseLeadsCsv("email\n")).toMatchObject({ ok: false });
    expect(parseLeadsCsv(`email\n${"a@x.com\n".repeat(MAX_IMPORT_ROWS + 1)}`)).toMatchObject({ ok: false });
  });
  it("colunas a mais que os títulos viram erro (separador sem aspas)", () => {
    expect(rowsOf("nome,email\nSilva, Ana,a@x.com")[0]!.errors[0]).toMatch(/mais colunas/);
  });
});

describe("CSV: escrita", () => {
  it("nenhum valor vira fórmula na planilha", () => {
    for (const v of ["=1+1", "+55", "-2", "@SUM(A1)", "\t=1", "\r=1", " =1", "\n=1"]) {
      expect(csvCell(v).replace(/^"/, "")).toMatch(/^'/);
    }
    expect(csvCell("Ana")).toBe("Ana");
  });
  it("escapa aspas, separador e quebra de linha, e a importação lê de volta", () => {
    const original = ['Ana "Nina"; Silva', "ana@x.com", "=HYPERLINK(1)\nlinha 2"];
    const csv = toCsv([["Nome", "E-mail", "Observações"], original]);
    const [r] = rowsOf(csv);
    expect(r!.lead).toMatchObject({ name: original[0], email: original[1], notes: original[2] });
  });
});

describe("datas, números e contato", () => {
  it("datas em português e ISO; inválidas são recusadas", () => {
    expect(parseDate("31/12/2025")?.toISOString()).toBe("2025-12-31T15:00:00.000Z");
    expect(parseDate("2026-01-02T03:04:05Z")?.toISOString()).toBe("2026-01-02T03:04:05.000Z");
    expect(parseDate("2026-01-02 03:04:05+0000")?.toISOString()).toBe("2026-01-02T03:04:05.000Z");
    for (const v of ["30/02/2026", "13/13/2026", "ontem", "2026-02-30", "01/01/2026 25:00"])
      expect(parseDate(v)).toBeNull();
  });
  it("números digitados em português ou com ponto decimal", () => {
    for (const [raw, n] of [
      ["1.234,56", 1234.56],
      ["1,234.56", 1234.56],
      ["R$ 1.234", 1234],
      ["1.234.567", 1234567],
      ["12,5", 12.5],
      ["12.5", 12.5],
      ["0", 0],
      ["40%", 40],
      ["-3", -3],
    ] as const)
      expect(parseDecimal(raw), raw).toBe(n);
    for (const raw of ["", "abc", "1,2,3", "--1", ".", "1e9"]) expect(parseDecimal(raw), raw).toBeNull();
    expect(decimalField(1234.5)).toBe("1234,5");
    expect(decimalField(null)).toBe("");
  });
  it("telefone e e-mail em formato único", () => {
    for (const v of ["(11) 98888-7777", "011 98888 7777", "+55 11 98888-7777", "5511988887777"])
      expect(normalizePhone(v), v).toBe("5511988887777");
    expect(normalizePhone("+351 912 345 678")).toBe("351912345678");
    for (const v of ["123", "98888-7777", "ligar", "", "11 98888-7777 ramal 2"])
      expect(normalizePhone(v), v).toBeNull();
    expect(formatPhone("5511988887777")).toBe("(11) 98888-7777");
    expect(formatPhone("351912345678")).toBe("+351912345678");
    expect(normalizeEmail(" Ana@Empresa.COM.br ")).toBe("ana@empresa.com.br");
    for (const v of ["ana", "ana@", "a b@x.com", "ana@x", "a@x.com,b@x.com"]) expect(normalizeEmail(v), v).toBeNull();
  });
  it("máscara não revela o contato", () => {
    expect(maskEmail("ana.maria@empresa.com")).toBe("a•••@empresa.com");
    expect(maskPhone("5511988887777")).toBe("•••• ••77");
    expect(maskEmail(null)).toBeNull();
  });
});

describe("etapas do funil", () => {
  const none = { mqlAt: null, sqlAt: null, customerAt: null, lostAt: null };
  const [t1, t2, t3] = [new Date(1000), new Date(2000), new Date(3000)];
  it("avançar preenche as puladas e mantém as anteriores", () => {
    expect(stageTimes(none, "cliente", t1)).toEqual({ mqlAt: t1, sqlAt: t1, customerAt: t1, lostAt: null });
    const mql = stageTimes(none, "mql", t1);
    expect(stageTimes(mql, "sql", t2)).toEqual({ mqlAt: t1, sqlAt: t2, customerAt: null, lostAt: null });
  });
  it("voltar apaga as seguintes; perder guarda até onde chegou; reabrir limpa a perda", () => {
    const sql = stageTimes(stageTimes(none, "mql", t1), "sql", t2);
    expect(stageTimes(sql, "lead", t3)).toEqual(none);
    const lost = stageTimes(sql, "perdido", t3);
    expect(lost).toEqual({ mqlAt: t1, sqlAt: t2, customerAt: null, lostAt: t3 });
    expect(stageTimes(lost, "sql", t3)).toEqual(sql);
  });
});

describe("UTM", () => {
  it("monta o link, troca UTMs antigos e mantém parâmetros e âncora", () => {
    const r = buildUtmUrl({
      url: "https://site.com.br/oferta?ref=1&utm_source=velho&utm_term=velho#form",
      source: "Facebook",
      medium: "CPC",
      campaign: "Promoção de Verão 2027",
      content: "Vídeo A",
    });
    expect(r).toEqual({
      ok: true,
      url: "https://site.com.br/oferta?ref=1&utm_source=facebook&utm_medium=cpc&utm_campaign=promocao-de-verao-2027&utm_content=video-a#form",
    });
  });
  it("completa https e recusa endereço inválido ou campo vazio", () => {
    const base = { source: "google", medium: "cpc", campaign: "x" };
    expect(buildUtmUrl({ ...base, url: "site.com.br" })).toMatchObject({ ok: true });
    for (const url of ["", "javascript:alert(1)", "ftp://x.com", "nada"])
      expect(buildUtmUrl({ ...base, url }), url).toMatchObject({ ok: false, field: "url" });
    expect(buildUtmUrl({ ...base, url: "https://x.com", campaign: " ! " })).toMatchObject({ field: "campaign" });
    expect(utmValue("  Black   Friday!! ")).toBe("black-friday");
  });
  it("deduz a origem do lead", () => {
    for (const [s, m, out] of [
      ["", "", "direct"],
      ["facebook", "cpc", "meta_ads"],
      ["ig", "paid_social", "meta_ads"],
      ["google", "cpc", "google_ads"],
      ["tiktok", "paid", "other_ads"],
      ["google", "organic", "seo"],
      ["instagram", "bio", "social"],
      ["newsletter", "email", "email"],
      ["parceiro", "referral", "referral"],
      ["folha", "imprensa", "pr"],
      ["blog", "banner", "other"],
    ] as const)
      expect(sourceFromUtm(s, m), `${s}/${m}`).toBe(out);
  });
});

describe("glossário", () => {
  it("tem todos os termos pedidos pelos sócios, sem repetição", () => {
    const siglas = GLOSSARY.map((t) => t.sigla.toUpperCase());
    for (const s of "CPA CPC CPM CPL CTR ROAS ROI CRO MQL SQL LP CTA CAC LTV MRR ARR NPS CHURN SEO SEM CRM CDP UGC PR".split(
      " ",
    ))
      expect(siglas, s).toContain(s);
    expect(GLOSSARY.length).toBeGreaterThanOrEqual(25);
    expect(new Set(GLOSSARY.map((t) => t.id)).size).toBe(GLOSSARY.length);
    for (const g of GLOSSARY_GROUPS) expect(GLOSSARY.some((t) => t.group === g)).toBe(true);
    expect(glossaryTerm("cac")?.formula).toContain("novos clientes");
    expect(glossaryTerm("nada")).toBeUndefined();
  });
  it("busca sem acento e sem maiúscula", () => {
    expect(searchGlossary("AQUISICAO").map((t) => t.id)).toEqual(expect.arrayContaining(["cpa", "cac"]));
    expect(searchGlossary("zzz")).toEqual([]);
    expect(searchGlossary(" ")).toHaveLength(GLOSSARY.length);
  });
});

describe("código para a página de destino", () => {
  const input = {
    leadUrl: "https://prisma.exemplo.com/api/publico/leads/abc",
    visitUrl: "https://prisma.exemplo.com/api/publico/leads/abc/visita",
    ctaText: `Quero "já" <b>`,
    consentText: "</label><script>alert(1)</script>",
  };
  it("escapa os textos da agência e tem os campos que o recebimento lê", () => {
    const html = formSnippet(input);
    expect(html).toContain("Quero &quot;já&quot; &lt;b&gt;");
    expect(html).not.toContain("<script>");
    for (const name of ["nome", "email", "telefone", "empresa_site", "consentimento"])
      expect(html).toContain(`name="${name}"`);
  });
  it("o script usa só o endereço de visita", () => {
    const s = visitSnippet({ ...input, visitUrl: "https://x.com/</script>" });
    expect(s.match(/<\/script>/g)).toHaveLength(1);
    expect(visitSnippet(input)).toContain(input.visitUrl);
    // Duas páginas no mesmo domínio contam separadas.
    expect(visitSnippet(input)).toContain('"prisma_visita:" + location.pathname');
  });
});
