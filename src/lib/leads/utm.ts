/** Monta links com UTM. Valores padronizados (minúsculas, sem acento, hífen) para não dividir a mesma campanha em duas. */
export interface UtmInput {
  url: string;
  source: string;
  medium: string;
  campaign: string;
  term?: string;
  content?: string;
}

export function utmValue(raw: string): string {
  return raw
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9._~{}|+-]+/g, "-")
    .replace(/-{2,}/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 200);
}

export type UtmResult =
  { ok: true; url: string } | { ok: false; field: "url" | "source" | "medium" | "campaign"; error: string };

export function buildUtmUrl(input: UtmInput): UtmResult {
  let url: URL;
  try {
    const raw = input.url.trim();
    url = new URL(/^[a-z][a-z0-9+.-]*:/i.test(raw) ? raw : `https://${raw}`);
  } catch {
    return { ok: false, field: "url", error: "Informe o endereço da página, com https://." };
  }
  if (!/^https?:$/.test(url.protocol) || !url.hostname.includes("."))
    return { ok: false, field: "url", error: "Informe o endereço da página, com https://." };
  const values = {
    utm_source: utmValue(input.source),
    utm_medium: utmValue(input.medium),
    utm_campaign: utmValue(input.campaign),
    utm_term: utmValue(input.term ?? ""),
    utm_content: utmValue(input.content ?? ""),
  };
  if (!values.utm_source) return { ok: false, field: "source", error: "Informe a origem." };
  if (!values.utm_medium) return { ok: false, field: "medium", error: "Informe o meio." };
  if (!values.utm_campaign) return { ok: false, field: "campaign", error: "Informe a campanha." };
  // Troca os UTMs que já estavam no link e mantém os outros parâmetros e a âncora.
  for (const [k, v] of Object.entries(values)) {
    url.searchParams.delete(k);
    if (v) url.searchParams.set(k, v);
  }
  return { ok: true, url: url.toString() };
}
