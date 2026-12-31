/** Ordenação de tabelas pela URL (`?ordem=valor&dir=desc`). */
export interface Sort<K extends string = string> {
  key: K;
  dir: "asc" | "desc";
}

/**
 * Lê a ordem da URL. `columns` diz por onde cada coluna começa ao clicar nela
 * pela primeira vez (texto de A a Z, números do maior para o menor).
 */
export function parseSort<K extends string>(
  columns: Record<K, Sort["dir"]>,
  raw: { ordem?: string; dir?: string },
): Sort<K> | undefined {
  if (!raw.ordem || !Object.hasOwn(columns, raw.ordem)) return undefined;
  const key = raw.ordem as K;
  return { key, dir: raw.dir === "asc" || raw.dir === "desc" ? raw.dir : columns[key] };
}

/** Sentido do próximo clique: inverte a coluna atual; nas outras, o sentido inicial. */
export function nextDir<K extends string>(columns: Record<K, Sort["dir"]>, current: Sort<K>, key: K): Sort["dir"] {
  if (current.key !== key) return columns[key];
  return current.dir === "asc" ? "desc" : "asc";
}
