import { AGENCY_TIME_ZONE } from "@/lib/schedule-time";

/**
 * O mês da agência vira à meia-noite de Brasília. O banco roda em UTC: sem isto,
 * o que acontece depois das 21h do último dia cairia no mês seguinte.
 */

/** Início do mês corrente, para comparar com colunas de data e hora. */
export const THIS_MONTH = `(date_trunc('month', now() AT TIME ZONE '${AGENCY_TIME_ZONE}') AT TIME ZONE '${AGENCY_TIME_ZONE}')`;

/** Primeiro dia do mês corrente, para comparar com colunas de data. */
export const THIS_MONTH_DAY = `date_trunc('month', now() AT TIME ZONE '${AGENCY_TIME_ZONE}')::date`;

/** Início do mês de `param` (primeiro dia, em data) e do mês seguinte. */
export const monthStart = (param: string) => `(${param}::date::timestamp AT TIME ZONE '${AGENCY_TIME_ZONE}')`;
export const monthStop = (param: string) =>
  `((${param}::date + interval '1 month') AT TIME ZONE '${AGENCY_TIME_ZONE}')`;
