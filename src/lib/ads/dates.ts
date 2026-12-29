/** Dias no calendário da conta de anúncios, sempre como texto AAAA-MM-DD (sem fuso embutido). */

export interface DateWindow {
  since: string;
  until: string;
  days: number;
}

const DAY_MS = 86_400_000;
const toMs = (date: string) => Date.parse(`${date}T00:00:00Z`);

export function addDays(date: string, days: number): string {
  return new Date(toMs(date) + days * DAY_MS).toISOString().slice(0, 10);
}

export function daysBetween(from: string, to: string): number {
  return Math.round((toMs(to) - toMs(from)) / DAY_MS);
}

/** Data local num fuso. Fuso desconhecido usa o horário de Brasília. */
export function dateInTimeZone(now: Date, timeZone: string): string {
  const format = (tz: string) =>
    new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
  try {
    return format(timeZone);
  } catch {
    return format("America/Sao_Paulo");
  }
}

export function hourInTimeZone(now: Date, timeZone: string): number {
  const format = (tz: string) =>
    Number(new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", hourCycle: "h23" }).format(now));
  try {
    return format(timeZone);
  } catch {
    return format("America/Sao_Paulo");
  }
}

/** Janela de `days` dias que termina em `until` (inclusive). */
export function windowEnding(until: string, days: number): DateWindow {
  return { since: addDays(until, -(days - 1)), until, days };
}

/** Janela do mesmo tamanho imediatamente anterior. */
export function previousWindow(w: DateWindow): DateWindow {
  return windowEnding(addDays(w.since, -1), w.days);
}

export function eachDay(w: DateWindow): string[] {
  return Array.from({ length: w.days }, (_, i) => addDays(w.since, i));
}

export function daysInMonth(date: string): number {
  const [y, m] = date.split("-").map(Number);
  return new Date(Date.UTC(y!, m!, 0)).getUTCDate();
}

/** "2026-12-05" → "05/12". */
export function shortDate(date: string): string {
  return `${date.slice(8, 10)}/${date.slice(5, 7)}`;
}

export function windowLabel(w: DateWindow): string {
  return w.days === 1 ? shortDate(w.until) : `${shortDate(w.since)} a ${shortDate(w.until)}`;
}
