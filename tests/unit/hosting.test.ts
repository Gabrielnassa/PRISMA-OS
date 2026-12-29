import { describe, expect, it } from "vitest";
import { dailyAt, everyMinutes } from "../../src/lib/schedule-time";
import { pgConfig, readCertificate } from "../../src/server/db/connection";
import { withUser } from "../../src/server/ops/managed-database";
import { SupabaseStorageDriver } from "../../src/server/storage/supabase";
import { fakeSupabaseStorage } from "../support/fake-supabase-storage";

const SECRET = "sb_secret_chave-de-teste-0123456789";
const PEM = "-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----";
const driver = (fake: ReturnType<typeof fakeSupabaseStorage>, secretKey = SECRET) =>
  new SupabaseStorageDriver({
    url: "https://projeto.supabase.co/",
    secretKey,
    bucket: "prisma",
    fetch: fake.fetch,
  });
const all = async (it: AsyncIterable<string>) => {
  const out: string[] = [];
  for await (const v of it) out.push(v);
  return out;
};

describe("horários recorrentes", () => {
  it("calcula o próximo horário no fuso da agência", () => {
    // 7h59 e 8h00 em São Paulo (UTC-3).
    expect(dailyAt(8)(new Date("2027-01-04T10:59:00Z")).toISOString()).toBe("2027-01-04T11:00:00.000Z");
    expect(dailyAt(8)(new Date("2027-01-04T11:00:00Z")).toISOString()).toBe("2027-01-05T11:00:00.000Z");
    // Depois das 21h de SP já é outro dia em UTC.
    expect(dailyAt(23, 30)(new Date("2027-01-05T01:00:00Z")).toISOString()).toBe("2027-01-05T02:30:00.000Z");
  });

  it("respeita o dia da semana e o horário de verão de outros fusos", () => {
    // Segunda-feira seguinte.
    expect(dailyAt(8, 0, { weekday: 1 })(new Date("2027-01-05T12:00:00Z")).toISOString()).toBe(
      "2027-01-11T11:00:00.000Z",
    );
    const ny = dailyAt(8, 0, { timeZone: "America/New_York" });
    expect(ny(new Date("2027-01-10T00:00:00Z")).toISOString()).toBe("2027-01-10T13:00:00.000Z");
    expect(ny(new Date("2027-07-10T00:00:00Z")).toISOString()).toBe("2027-07-10T12:00:00.000Z");
    expect(everyMinutes(60)(new Date("2027-01-01T00:00:00Z")).toISOString()).toBe("2027-01-01T01:00:00.000Z");
  });
});

describe("conexão com banco gerenciado", () => {
  it("confere o certificado quando informado e ignora o sslmode da URL", () => {
    const cfg = pgConfig("postgres://u:p@h:5432/db?sslmode=no-verify", PEM);
    expect(cfg.connectionString).not.toContain("sslmode");
    expect(cfg.ssl).toEqual({ ca: PEM, rejectUnauthorized: true });
    expect(readCertificate(Buffer.from(PEM).toString("base64"))).toBe(PEM);
    expect(readCertificate(PEM.replaceAll("\n", "\\n"))).toBe(PEM);
    expect(pgConfig("postgres://u:p@h/db", "")).toEqual({ connectionString: "postgres://u:p@h/db" });
    expect(() => readCertificate("qualquer coisa")).toThrow(/não é um certificado/);
  });

  it("mantém o código do projeto no usuário do pooler", () => {
    const url = withUser("postgresql://postgres.abcdefghijklmnopqrst:x@pooler:5432/postgres", "prisma_owner", "s/nha");
    expect(new URL(url).username).toBe("prisma_owner.abcdefghijklmnopqrst");
    expect(decodeURIComponent(new URL(url).password)).toBe("s/nha");
    expect(new URL(withUser("postgres://postgres:x@localhost/db", "prisma_owner", "a")).username).toBe("prisma_owner");
  });
});

describe("arquivos no Supabase", () => {
  it("grava, lê, lista em pastas e apaga", async () => {
    const fake = fakeSupabaseStorage({ secretKey: SECRET });
    const d = driver(fake);
    await d.ensureBucket();
    await d.ensureBucket();
    expect((await d.healthCheck()).ok).toBe(true);
    await d.put("media/a/1.png", Buffer.from("um"));
    await d.put("media/b/2.jpg", Buffer.from("dois"));
    expect((await d.get("media/a/1.png")).toString()).toBe("um");
    expect((await all(d.list())).sort()).toEqual(["media/a/1.png", "media/b/2.jpg"]);
    await d.delete("media/a/1.png");
    await d.delete("media/a/1.png");
    await expect(d.get("media/a/1.png")).rejects.toThrow(/404/);
  });

  it("guarda arquivos pequenos em memória, menos os de publicação, e nunca serve versão antiga", async () => {
    const fake = fakeSupabaseStorage({ secretKey: SECRET });
    const d = driver(fake);
    await d.put("media/x.png", Buffer.from("v1"));
    await d.get("media/x.png");
    await d.get("media/x.png");
    expect(fake.calls.filter((c) => c === "GET /object/prisma/media/x.png")).toHaveLength(1);
    await d.put("media/x.png", Buffer.from("v2"));
    expect((await d.get("media/x.png")).toString()).toBe("v2");
    await d.put("publish/p/1.jpg", Buffer.from("a"));
    await d.get("publish/p/1.jpg");
    await d.get("publish/p/1.jpg");
    expect(fake.calls.filter((c) => c === "GET /object/prisma/publish/p/1.jpg")).toHaveLength(2);
  });

  it("repete falhas passageiras, explica recusas e não aceita pasta pública nem caminho estranho", async () => {
    const slow = fakeSupabaseStorage({ secretKey: SECRET, failFirst: 2 });
    await driver(slow).put("media/a.png", Buffer.from("x"));
    expect(slow.files.size).toBe(1);
    const fake = fakeSupabaseStorage({ secretKey: SECRET, publicBucket: true });
    await expect(driver(fake, "sb_secret_errada-000000000000").put("media/a.png", Buffer.from("x"))).rejects.toThrow(
      /403/,
    );
    await driver(fake).ensureBucket();
    expect((await driver(fake).healthCheck()).detail).toMatch(/pública/);
    await expect(driver(fake).get("../segredo.png")).rejects.toThrow(/inválida/);
  });
});
