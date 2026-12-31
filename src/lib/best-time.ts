/**
 * Melhor dia e horário para postar. Contas fixas, sem IA, sem banco e sem
 * relógio: a mesma entrada dá sempre a mesma saída.
 *
 * A base é o histórico do próprio perfil. Cada post é comparado com a mediana
 * do perfil e a nota de um horário é a média dos posts feitos nele e perto
 * dele. Com poucos posts num horário, a nota é puxada para o normal, para um
 * post de sorte não virar regra. Sem histórico suficiente, a resposta é um
 * estudo publicado, sempre identificado como ponto de partida.
 */

export type BestTimeNetwork = "instagram" | "facebook" | "tiktok" | "youtube";

/** 0 = domingo. */
export const WEEKDAYS = ["domingo", "segunda", "terça", "quarta", "quinta", "sexta", "sábado"] as const;
export const WEEKDAYS_SHORT = ["dom", "seg", "ter", "qua", "qui", "sex", "sáb"] as const;

export interface PastPost {
  /** Instante da publicação (ISO 8601). */
  at: string;
  /** Curtidas, comentários, compartilhamentos e salvamentos. */
  interactions: number;
}

export interface Slot {
  weekday: number;
  hour: number;
  /** 1 = o normal do perfil; 1,4 = 40% acima. Em horário de estudo, `null`. */
  lift: number | null;
  /** Posts feitos nesse horário ou uma hora antes ou depois, no mesmo dia da semana. */
  posts: number;
  source: "historico" | "estudo";
}

export type Confidence = "inicial" | "baixa" | "media" | "alta";
export const CONFIDENCE_LABELS: Record<Confidence, string> = {
  inicial: "Ponto de partida",
  baixa: "Confiança baixa",
  media: "Confiança média",
  alta: "Confiança alta",
};

export interface BestTimes {
  network: BestTimeNetwork;
  confidence: Confidence;
  /** Posts usados na conta. */
  sample: number;
  /** Do melhor para o pior. */
  slots: Slot[];
  /** Horário bom no estudo e nunca testado pelo perfil. */
  toTest: Slot | null;
  /** Nota de cada dia da semana com pelo menos 3 posts (1 = normal). */
  days: Array<{ weekday: number; lift: number; posts: number }>;
  study: Study;
}

export interface Study {
  name: string;
  posts: string;
  published: string;
  url: string;
  /** Três melhores horários de cada dia, do primeiro ao terceiro; índice 0 = domingo. */
  hours: ReadonlyArray<readonly [number, number, number]>;
  /** Os três melhores da semana. */
  top: ReadonlyArray<{ weekday: number; hour: number }>;
}

/** Estudos da Buffer conferidos em 29/12/2026. São mundiais (não há recorte do Brasil) e em horário local. */
export const STUDIES: Record<BestTimeNetwork, Study> = {
  instagram: {
    name: "Buffer",
    posts: "9,6 milhões de posts",
    published: "jan/2026",
    url: "https://buffer.com/pt/resources/melhor-horario-para-postar-no-instagram",
    hours: [
      [21, 22, 20],
      [19, 18, 20],
      [19, 15, 17],
      [12, 18, 8],
      [9, 8, 7],
      [22, 21, 6],
      [21, 22, 20],
    ],
    top: [
      { weekday: 4, hour: 9 },
      { weekday: 3, hour: 12 },
      { weekday: 3, hour: 18 },
    ],
  },
  facebook: {
    name: "Buffer",
    posts: "14 milhões de posts",
    published: "out/2026",
    url: "https://buffer.com/resources/best-time-to-post-on-facebook/",
    hours: [
      [10, 9, 8],
      [21, 22, 19],
      [8, 19, 7],
      [8, 9, 18],
      [9, 8, 10],
      [8, 7, 6],
      [22, 6, 21],
    ],
    top: [
      { weekday: 4, hour: 9 },
      { weekday: 3, hour: 8 },
      { weekday: 0, hour: 10 },
    ],
  },
  tiktok: {
    name: "Buffer",
    posts: "7,1 milhões de posts",
    published: "set/2026",
    url: "https://buffer.com/resources/best-time-to-post-on-tiktok/",
    hours: [
      [9, 13, 12],
      [13, 11, 8],
      [6, 22, 7],
      [22, 6, 21],
      [13, 22, 6],
      [18, 22, 20],
      [17, 16, 15],
    ],
    top: [
      { weekday: 0, hour: 9 },
      { weekday: 1, hour: 13 },
      { weekday: 0, hour: 13 },
    ],
  },
  youtube: {
    name: "Buffer",
    posts: "1,8 milhão de vídeos",
    published: "jul/2026",
    url: "https://buffer.com/resources/best-time-to-post-on-youtube/",
    hours: [
      [10, 9, 12],
      [9, 22, 7],
      [9, 11, 8],
      [7, 15, 17],
      [17, 18, 7],
      [12, 11, 15],
      [12, 10, 15],
    ],
    top: [
      { weekday: 0, hour: 10 },
      { weekday: 0, hour: 9 },
      { weekday: 5, hour: 12 },
    ],
  },
};

const HOUR = 3_600_000;
/** Brasília, sem horário de verão desde 2019. */
const OFFSET = 3 * HOUR;
/** Um post ainda soma interações nos primeiros dois dias (e a Meta atrasa os números até 48 h). */
export const SETTLE_HOURS = 48;
/** O comportamento do público muda: posts com mais de um ano não contam. */
export const HISTORY_DAYS = 365;
/** Abaixo disso o histórico não diz nada sobre horário. */
export const MIN_SAMPLE = 10;
/** Posts "no normal" somados a cada horário antes da média. */
const PRIOR = 2;
/** Um viral não pode pesar mais que três posts normais. */
const MAX_LIFT = 3;
const SLOTS = 5;

const local = (at: Date) => {
  const d = new Date(at.getTime() - OFFSET);
  return { weekday: d.getUTCDay(), hour: d.getUTCHours(), minute: d.getUTCMinutes() };
};

function median(values: number[]): number {
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}

const confidenceOf = (sample: number): Confidence => (sample >= 60 ? "alta" : sample >= 30 ? "media" : "baixa");

export function studySlots(network: BestTimeNetwork): Slot[] {
  const s = STUDIES[network];
  const rest = s.hours.map((h, weekday) => ({ weekday, hour: h[0] }));
  const all = [...s.top, ...rest.filter((r) => !s.top.some((t) => t.weekday === r.weekday && t.hour === r.hour))];
  return all.map((x) => ({ ...x, lift: null, posts: 0, source: "estudo" as const }));
}

export function bestTimes(network: BestTimeNetwork, posts: PastPost[], now: Date): BestTimes {
  const study = STUDIES[network];
  const usable = posts
    .map((p) => ({ at: new Date(p.at), value: Math.max(0, p.interactions) }))
    .filter(({ at }) => {
      const age = now.getTime() - at.getTime();
      return age >= SETTLE_HOURS * HOUR && age <= HISTORY_DAYS * 24 * HOUR;
    });
  const mid = usable.length ? median(usable.map((u) => u.value)) : 0;
  const fromStudy: BestTimes = {
    network,
    confidence: "inicial",
    sample: usable.length,
    slots: studySlots(network).slice(0, SLOTS),
    toTest: null,
    days: [],
    study,
  };
  // Com mediana zero (a maioria sem nenhuma interação) não há o que comparar.
  if (usable.length < MIN_SAMPLE || mid === 0) return fromStudy;

  const rows = usable.map((u) => ({ ...local(u.at), lift: Math.min(u.value / mid, MAX_LIFT) }));
  const slots: Slot[] = [];
  for (let weekday = 0; weekday < 7; weekday++)
    for (let hour = 0; hour < 24; hour++) {
      const same = rows.filter((r) => r.weekday === weekday && Math.abs(r.hour - hour) <= 1);
      // Só recomenda horário em que o perfil já postou pelo menos duas vezes.
      if (same.length < 2 || !same.some((r) => r.hour === hour)) continue;
      let sum = PRIOR;
      let weight = PRIOR;
      for (const r of same) {
        const w = r.hour === hour ? 1 : 0.5;
        sum += w * r.lift;
        weight += w;
      }
      slots.push({ weekday, hour, lift: sum / weight, posts: same.length, source: "historico" });
    }
  slots.sort((a, b) => b.lift! - a.lift! || b.posts - a.posts || a.weekday - b.weekday || a.hour - b.hour);
  const best: Slot[] = [];
  for (const s of slots) {
    if (s.lift! <= 1) break;
    // Horas vizinhas do mesmo dia contam a mesma história: fica só a melhor.
    if (best.some((b) => b.weekday === s.weekday && Math.abs(b.hour - s.hour) <= 1)) continue;
    best.push(s);
    if (best.length === SLOTS) break;
  }
  const untested = studySlots(network).find(
    (s) => !rows.some((r) => r.weekday === s.weekday && Math.abs(r.hour - s.hour) <= 1),
  );
  if (!best.length) return { ...fromStudy, toTest: untested ?? null };

  const days = WEEKDAYS.flatMap((_, weekday) => {
    const d = rows.filter((r) => r.weekday === weekday);
    if (d.length < 3) return [];
    return [{ weekday, posts: d.length, lift: (d.reduce((a, r) => a + r.lift, 0) + PRIOR) / (d.length + PRIOR) }];
  }).sort((a, b) => b.lift - a.lift);
  return {
    network,
    confidence: confidenceOf(usable.length),
    sample: usable.length,
    slots: best,
    toTest: untested ?? null,
    days,
    study,
  };
}

export interface Suggestion {
  /** Instante sugerido (ISO 8601). */
  at: string;
  slot: Slot;
}

export interface UpcomingOptions {
  now: Date;
  count: number;
  /** Publicações já marcadas na mesma rede (ISO 8601). */
  taken?: string[];
  /** Quantos dias à frente procurar. */
  days?: number;
  /** Primeiro dia aceito, AAAA-MM-DD (ex.: a data da pauta). */
  from?: string;
}

/** Dia no horário de Brasília, AAAA-MM-DD. */
export const localDay = (iso: string | Date) => new Date(new Date(iso).getTime() - OFFSET).toISOString().slice(0, 10);

/**
 * Próximas datas para os melhores horários, no máximo uma por dia e nunca num
 * dia que já tem post marcado na mesma rede. Escolhe as melhores notas e
 * devolve em ordem de data.
 */
export function upcoming(slots: Slot[], o: UpcomingOptions): Suggestion[] {
  const busy = new Set((o.taken ?? []).map(localDay));
  // Meia hora de folga para a pessoa conferir antes de sair.
  const earliest = o.now.getTime() + 30 * 60_000;
  const firstDay = o.from && o.from > localDay(o.now) ? o.from : localDay(o.now);
  const base = Date.parse(`${firstDay}T00:00:00-03:00`);
  const options: Array<Suggestion & { rank: number }> = [];
  for (let i = 0; i < (o.days ?? 14); i++) {
    const midnight = base + i * 24 * HOUR;
    const { weekday } = local(new Date(midnight));
    if (busy.has(localDay(new Date(midnight)))) continue;
    slots.forEach((slot, rank) => {
      const at = midnight + slot.hour * HOUR;
      if (slot.weekday === weekday && at >= earliest) options.push({ at: new Date(at).toISOString(), slot, rank });
    });
  }
  options.sort((a, b) => a.rank - b.rank || a.at.localeCompare(b.at));
  const chosen: Suggestion[] = [];
  for (const { at, slot } of options) {
    if (chosen.length === o.count) break;
    if (chosen.some((c) => localDay(c.at) === localDay(at))) continue;
    chosen.push({ at, slot });
  }
  return chosen.sort((a, b) => a.at.localeCompare(b.at));
}

/** O melhor horário para um dia já escolhido (a data da pauta). */
export function bestHourOn(times: BestTimes, day: string): { hour: number; source: Slot["source"] } {
  const { weekday } = local(new Date(`${day}T12:00:00-03:00`));
  const known = times.slots.find((s) => s.weekday === weekday);
  return known
    ? { hour: known.hour, source: known.source }
    : { hour: times.study.hours[weekday]![0], source: "estudo" };
}

/** "quinta às 9h". */
export const slotLabel = (s: Pick<Slot, "weekday" | "hour">) => `${WEEKDAYS[s.weekday]} às ${s.hour}h`;

/** O motivo da sugestão, com o número que a sustenta. */
export function slotReason(s: Slot, study: Study): string {
  if (s.source === "estudo" || s.lift === null) return `Estudo da ${study.name} com ${study.posts}`;
  const pct = Math.round((s.lift - 1) * 100);
  return `${pct > 0 ? `${pct}% acima do normal` : "No normal"} do perfil, em ${s.posts} posts`;
}

/** Valor do campo de data e hora do formulário, no horário de Brasília. */
export const toLocalInput = (iso: string) => new Date(new Date(iso).getTime() - OFFSET).toISOString().slice(0, 16);

/** "qui 07/01 às 9h" (com minutos quando houver). */
export function whenLabel(iso: string): string {
  const { weekday, hour, minute } = local(new Date(iso));
  const [, m, d] = localDay(iso).split("-");
  return `${WEEKDAYS_SHORT[weekday]} ${d}/${m} às ${hour}h${minute ? String(minute).padStart(2, "0") : ""}`;
}
