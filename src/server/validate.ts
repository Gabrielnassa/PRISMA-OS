import type { z } from "zod";
import { ValidationError } from "./errors";

/** Confere a entrada pelo esquema; o que não passa vira a mensagem do próprio campo, nunca "erro inesperado". */
export function parseInput<S extends z.ZodType>(schema: S, input: unknown): z.output<S> {
  const p = schema.safeParse(input);
  if (p.success) return p.data;
  const fieldErrors: Record<string, string> = {};
  for (const i of p.error.issues) fieldErrors[String(i.path[0])] ??= i.message;
  throw new ValidationError(p.error.issues[0]!.message, fieldErrors);
}
