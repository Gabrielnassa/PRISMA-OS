import { describe, expect, it } from "vitest";
import {
  bestHourOn,
  bestTimes,
  localDay,
  slotLabel,
  slotReason,
  STUDIES,
  upcoming,
  type PastPost,
  type Slot,
} from "../../src/lib/best-time";

// Segunda-feira, 4 de janeiro de 2027, 10h em Brasília.
const now = new Date("2027-01-04T13:00:00Z");
/** Post `weeks` semanas antes de uma data-base (horário de Brasília). */
const post = (day: string, hour: number, weeks: number, interactions: number): PastPost => ({
  at: new Date(
    Date.parse(`${day}T${String(hour).padStart(2, "0")}:20:00-03:00`) - weeks * 7 * 86_400_000,
  ).toISOString(),
  interactions,
});
// 2026-12-29 é terça; 2026-12-31 é quinta.
const series = (day: string, hour: number, count: number, interactions: number) =>
  Array.from({ length: count }, (_, i) => post(day, hour, i, interactions));

describe("melhor horário para postar", () => {
  it("sem histórico, usa o estudo e diz que é ponto de partida", () => {
    const r = bestTimes("instagram", series("2026-12-29", 19, 9, 50), now);
    expect(r).toMatchObject({ confidence: "inicial", sample: 9, toTest: null });
    expect(r.slots[0]).toEqual({ weekday: 4, hour: 9, lift: null, posts: 0, source: "estudo" });
    expect(slotReason(r.slots[0]!, r.study)).toBe("Estudo da Buffer com 9,6 milhões de posts");
  });

  it("com histórico, o horário que rende mais no próprio perfil vence o estudo", () => {
    const r = bestTimes("instagram", [...series("2026-12-29", 19, 8, 100), ...series("2026-12-31", 9, 12, 40)], now);
    expect(r).toMatchObject({ confidence: "baixa", sample: 20 });
    expect(r.slots.map(slotLabel)).toEqual(["terça às 19h"]);
    // (2 + 8 × 2,5) ÷ 10 = 2,2 vezes o normal.
    expect(r.slots[0]!.lift).toBeCloseTo(2.2);
    expect(slotReason(r.slots[0]!, r.study)).toBe("120% acima do normal do perfil, em 8 posts");
    expect(r.days[0]).toMatchObject({ weekday: 2, posts: 8 });
    // Quinta às 9h já foi testada; o próximo do estudo ainda não.
    expect(r.toTest).toMatchObject({ weekday: 3, hour: 12, source: "estudo" });
  });

  it("um viral isolado não vira recomendação", () => {
    const r = bestTimes(
      "instagram",
      [post("2026-12-30", 3, 0, 5000), ...series("2026-12-29", 19, 6, 60), ...series("2026-12-31", 9, 8, 40)],
      now,
    );
    expect(r.slots.some((s) => s.hour === 3)).toBe(false);
    expect(r.slots.map(slotLabel)).toEqual(["terça às 19h"]);
  });

  it("ignora posts recentes demais, antigos demais e perfis sem interação", () => {
    const fresh = post("2027-01-03", 12, 0, 900);
    const old = post("2026-12-29", 12, 60, 900);
    expect(bestTimes("facebook", [...series("2026-12-29", 19, 9, 10), fresh, old], now).sample).toBe(9);
    expect(bestTimes("facebook", series("2026-12-29", 19, 30, 0), now).confidence).toBe("inicial");
  });

  it("todos os estudos cobrem os sete dias com horas válidas", () => {
    for (const s of Object.values(STUDIES)) {
      expect(s.hours).toHaveLength(7);
      expect(s.hours.flat().every((h) => h >= 0 && h <= 23)).toBe(true);
    }
  });
});

describe("próximas datas", () => {
  const slots: Slot[] = [
    { weekday: 1, hour: 10, lift: 2, posts: 5, source: "historico" },
    { weekday: 4, hour: 9, lift: 1.5, posts: 5, source: "historico" },
    { weekday: 4, hour: 20, lift: 1.2, posts: 5, source: "historico" },
  ];
  const at = (o: Partial<Parameters<typeof upcoming>[1]> = {}) =>
    upcoming(slots, { now, count: 3, ...o }).map((s) => s.at);

  it("devolve as melhores em ordem de data, uma por dia, com meia hora de folga", () => {
    // Hoje às 10h já não dá tempo: a próxima segunda é dia 11.
    expect(at()).toEqual(["2027-01-07T12:00:00.000Z", "2027-01-11T13:00:00.000Z", "2027-01-14T12:00:00.000Z"]);
  });

  it("pula dias com post marcado e respeita a data mínima", () => {
    expect(at({ taken: ["2027-01-12T01:00:00Z"], count: 2 })).toEqual([
      "2027-01-07T12:00:00.000Z",
      "2027-01-14T12:00:00.000Z",
    ]);
    expect(at({ from: "2027-01-08", count: 1 })).toEqual(["2027-01-11T13:00:00.000Z"]);
  });

  it("dá a melhor hora de um dia já definido", () => {
    const t = { ...bestTimes("instagram", [], now), slots };
    expect(bestHourOn(t, "2027-01-07")).toEqual({ hour: 9, source: "historico" });
    expect(bestHourOn(t, "2027-01-08")).toEqual({ hour: 22, source: "estudo" });
    expect(localDay("2027-01-08T02:59:00Z")).toBe("2027-01-07");
  });
});
