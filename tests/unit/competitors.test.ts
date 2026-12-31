import { describe, expect, it } from "vitest";
import { adLibraryUrl, pace } from "@/lib/competitors";

const now = new Date("2027-01-31T12:00:00Z");

describe("concorrentes", () => {
  it("ritmo dos últimos 30 dias; curtidas escondidas ficam fora da média", () => {
    const posts = [
      { postedAt: "2027-01-30T12:00:00Z", interactions: 100 },
      { postedAt: "2027-01-20T12:00:00Z", interactions: 50 },
      { postedAt: "2027-01-10T12:00:00Z", interactions: null },
      { postedAt: "2026-12-01T12:00:00Z", interactions: 9000 },
    ];
    expect(pace(posts, now)).toEqual({ posts: 3, perWeek: 0.7, averageInteractions: 75 });
    expect(pace([], now)).toEqual({ posts: 0, perWeek: 0, averageInteractions: null });
  });

  it("link da Biblioteca de Anúncios", () => {
    const u = new URL(adLibraryUrl("Clínica & Cia"));
    expect(u.hostname).toBe("www.facebook.com");
    expect(Object.fromEntries(u.searchParams)).toMatchObject({ country: "BR", q: "Clínica & Cia" });
  });
});
