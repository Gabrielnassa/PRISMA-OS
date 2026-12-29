/** Horários das tarefas recorrentes, sempre no fuso da agência. */
export const AGENCY_TIME_ZONE = "America/Sao_Paulo";

/** Próximo múltiplo de `minutes` contado a partir de agora. */
export function everyMinutes(minutes: number): (now: Date) => Date {
  return (now) => new Date(now.getTime() + minutes * 60_000);
}

function offsetMs(at: Date, timeZone: string): number {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    })
      .formatToParts(at)
      .map((p) => [p.type, p.value]),
  );
  const asUtc = Date.UTC(
    Number(parts.year),
    Number(parts.month) - 1,
    Number(parts.day),
    Number(parts.hour),
    Number(parts.minute),
    Number(parts.second),
  );
  return asUtc - Math.floor(at.getTime() / 1000) * 1000;
}

/** Próxima ocorrência de um horário local (ex.: 8, 0); `weekday` 0 = domingo restringe a um dia da semana. */
export function dailyAt(
  hour: number,
  minute = 0,
  opts: { weekday?: number; timeZone?: string } = {},
): (now: Date) => Date {
  const timeZone = opts.timeZone ?? AGENCY_TIME_ZONE;
  return (now) => {
    const local = new Date(now.getTime() + offsetMs(now, timeZone));
    for (let add = 0; add <= 8; add++) {
      const wall = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate() + add, hour, minute);
      if (opts.weekday !== undefined && new Date(wall).getUTCDay() !== opts.weekday) continue;
      const at = new Date(wall - offsetMs(new Date(wall), timeZone));
      if (at > now) return at;
    }
    throw new Error("Horário recorrente inválido");
  };
}
