/** CSV de leads: leitura tolerante (; , ou tabulação, aspas, BOM, quebras no campo) e escrita segura para planilhas. */
import { parseDecimal } from "../decimal";
import { normalizeEmail, normalizePhone } from "./contact";
import { SOURCE_LABELS, LEAD_SOURCES, isLeadSource, type LeadSource } from "./sources";
import { LEAD_STAGES, STAGE_LABELS, isLeadStage, type LeadStage } from "./stages";

export const MAX_IMPORT_ROWS = 2000;

/** Texto de um arquivo: UTF-8 ou, se não for válido, Windows-1252 (o padrão do Excel no Brasil). */
export function decodeCsv(bytes: Uint8Array): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("windows-1252").decode(bytes);
  }
}

export interface CsvRow {
  /** Linha do arquivo em que o registro começa (a primeira é 1). */
  line: number;
  cells: string[];
}

function split(text: string, delimiter: string): CsvRow[] {
  const rows: CsvRow[] = [];
  let cells: string[] = [];
  let cell = "";
  let quoted = false;
  let line = 1;
  let start = 1;
  const endRow = () => {
    cells.push(cell);
    cell = "";
    if (cells.some((c) => c.trim() !== "")) rows.push({ line: start, cells });
    cells = [];
  };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i++;
        } else quoted = false;
      } else {
        if (ch === "\n") line++;
        cell += ch;
      }
      continue;
    }
    if (ch === '"' && cell.trim() === "") {
      cell = "";
      quoted = true;
    } else if (ch === delimiter) {
      cells.push(cell);
      cell = "";
    } else if (ch === "\n") {
      endRow();
      line++;
      start = line;
    } else if (ch !== "\r") cell += ch;
  }
  if (cell !== "" || cells.length) endRow();
  return rows;
}

/** Separador pela linha de título, fora das aspas. */
function detectDelimiter(text: string): string {
  const count: Record<string, number> = { ";": 0, ",": 0, "\t": 0 };
  let quoted = false;
  for (const ch of text) {
    if (ch === '"') quoted = !quoted;
    else if (!quoted && ch === "\n") {
      if (Object.values(count).some((n) => n > 0)) break;
    } else if (!quoted && ch in count) count[ch]!++;
  }
  return Object.entries(count).reduce((best, x) => (x[1] > best[1] ? x : best))[0];
}

export function parseCsv(raw: string): CsvRow[] {
  // "sep=;" é uma instrução do Excel, não um registro.
  const text = raw.replace(/^\ufeff/, "").replace(/\r\n?/g, "\n");
  const sep = /^sep=(.)\n/i.exec(text);
  const body = sep ? text.replace(/^sep=.\n/i, "\n") : text;
  return split(body, sep?.[1] ?? detectDelimiter(body));
}

export const LEAD_COLUMNS = {
  name: "Nome",
  email: "E-mail",
  phone: "Telefone",
  source: "Origem",
  campaign: "Campanha",
  stage: "Etapa",
  value: "Valor",
  receivedAt: "Recebido em",
  lostReason: "Motivo da perda",
  notes: "Observações",
  utmSource: "utm_source",
  utmMedium: "utm_medium",
  utmCampaign: "utm_campaign",
  utmTerm: "utm_term",
  utmContent: "utm_content",
  consentText: "Consentimento",
  consentAt: "Consentimento em",
} as const;
export type LeadColumn = keyof typeof LEAD_COLUMNS;

const key = (s: string) =>
  s
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");

const ALIASES: Record<string, LeadColumn> = Object.fromEntries(
  (
    [
      ["name", ["nome", "nome completo", "name", "full name", "contato", "lead"]],
      ["email", ["email", "e-mail", "mail", "endereco de email"]],
      ["phone", ["telefone", "celular", "whatsapp", "phone", "phone number", "fone", "tel"]],
      ["source", ["origem", "source", "canal", "fonte"]],
      ["campaign", ["campanha", "campaign", "campaign name", "nome da campanha"]],
      ["stage", ["etapa", "stage", "fase", "status", "situacao"]],
      ["value", ["valor", "value", "valor da venda", "valor estimado"]],
      [
        "receivedAt",
        ["recebido em", "data", "criado em", "created time", "created at", "data de criacao", "data de entrada"],
      ],
      ["lostReason", ["motivo da perda", "motivo", "lost reason"]],
      ["notes", ["observacoes", "observacao", "notas", "notes", "mensagem", "comentario", "comentarios"]],
      ["utmSource", ["utm_source"]],
      ["utmMedium", ["utm_medium"]],
      ["utmCampaign", ["utm_campaign"]],
      ["utmTerm", ["utm_term"]],
      ["utmContent", ["utm_content"]],
      ["consentText", ["consentimento", "consent", "texto do consentimento"]],
      ["consentAt", ["consentimento em", "data do consentimento", "consent at"]],
    ] as Array<[LeadColumn, string[]]>
  ).flatMap(([col, names]) => names.map((n) => [key(n), col])),
);

export interface ImportedLead {
  name: string;
  email: string | null;
  phone: string | null;
  source: LeadSource | null;
  campaign: string;
  stage: LeadStage;
  value: number | null;
  receivedAt: Date | null;
  lostReason: string;
  notes: string;
  utmSource: string;
  utmMedium: string;
  utmCampaign: string;
  utmTerm: string;
  utmContent: string;
  consentText: string;
  consentAt: Date | null;
}

export interface ImportRow {
  line: number;
  lead: ImportedLead;
  errors: string[];
}

/** "31/12/2026", "31/12/2026 14:30" (horário de Brasília) ou ISO. */
export function parseDate(raw: string): Date | null {
  const v = raw.trim();
  const br = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})(?:[ T,]+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/.exec(v);
  const iso = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?)?(Z|[+-]\d{2}:?\d{2})?$/.exec(v);
  const p = br ? [br[3], br[2], br[1], br[4], br[5], br[6]] : iso ? iso.slice(1, 7) : null;
  if (!p) return null;
  const [y, mo, d, h = 12, mi = 0, s = 0] = p.map((x) => (x === undefined ? undefined : Number(x))) as number[];
  const check = new Date(Date.UTC(y!, mo! - 1, d!));
  if (check.getUTCMonth() !== mo! - 1 || check.getUTCDate() !== d || h > 23 || mi > 59 || s > 59) return null;
  const two = (n: number) => String(n).padStart(2, "0");
  const zone = iso?.[7] ?? "-03:00";
  const out = new Date(
    `${y}-${two(mo!)}-${two(d!)}T${two(h)}:${two(mi)}:${two(s)}${zone.replace(/^([+-]\d{2})(\d{2})$/, "$1:$2")}`,
  );
  return Number.isNaN(out.getTime()) ? null : out;
}

const SOURCE_BY_NAME = new Map<string, LeadSource>([
  ...LEAD_SOURCES.map((s) => [key(SOURCE_LABELS[s]), s] as const),
  ...(
    [
      ["facebook", "social"],
      ["instagram", "social"],
      ["facebook ads", "meta_ads"],
      ["instagram ads", "meta_ads"],
      ["meta ads", "meta_ads"],
      ["google ads", "google_ads"],
      ["google", "seo"],
      ["organico", "seo"],
      ["seo", "seo"],
      ["indicacao", "referral"],
      ["whatsapp", "email"],
      ["email", "email"],
      ["direto", "direct"],
      ["site", "direct"],
      ["imprensa", "pr"],
      ["ugc", "ugc"],
      ["outros", "other"],
      ["outro", "other"],
    ] as Array<[string, LeadSource]>
  ).map(([n, s]) => [key(n), s] as const),
]);
const STAGE_BY_NAME = new Map<string, LeadStage>([
  ...LEAD_STAGES.map((s) => [key(STAGE_LABELS[s]), s] as const),
  ["novo", "lead"],
  ["ganho", "cliente"],
  ["fechado", "cliente"],
  ["perdida", "perdido"],
]);

export type ImportParse = { ok: true; rows: ImportRow[]; ignored: string[] } | { ok: false; error: string };

/** Lê e confere cada linha. Repetidos dentro do próprio arquivo são marcados aqui; contra o banco, no serviço. */
export function parseLeadsCsv(text: string, now: Date = new Date()): ImportParse {
  const [header, ...body] = parseCsv(text);
  if (!header) return { ok: false, error: "O arquivo está vazio." };
  const map = header.cells.map((h) => ALIASES[key(h)]);
  const found = new Set(map.filter(Boolean));
  if (!found.has("email") && !found.has("phone"))
    return { ok: false, error: "A primeira linha precisa ter os títulos das colunas, com E-mail ou Telefone." };
  if (body.length === 0) return { ok: false, error: "O arquivo só tem a linha de títulos." };
  if (body.length > MAX_IMPORT_ROWS)
    return { ok: false, error: `Importe no máximo ${MAX_IMPORT_ROWS.toLocaleString("pt-BR")} linhas por arquivo.` };

  const seen = new Map<string, number>();
  const rows = body.map(({ line, cells }): ImportRow => {
    const get = (c: LeadColumn) => {
      const i = map.indexOf(c);
      // O apóstrofo vem da proteção contra fórmulas da nossa própria exportação.
      return i < 0 ? "" : (cells[i] ?? "").trim().replace(/^'(?=[=+\-@])/, "");
    };
    const errors: string[] = [];
    const limited = (c: LeadColumn, max: number) => {
      const v = get(c);
      if (v.length > max) errors.push(`${LEAD_COLUMNS[c]}: no máximo ${max} caracteres`);
      return v.slice(0, max);
    };
    const parsed = <T>(c: LeadColumn, fn: (v: string) => T | null | undefined, msg: string): T | null => {
      const v = get(c);
      if (!v) return null;
      const r = fn(v) ?? null;
      if (r === null) errors.push(msg);
      return r;
    };
    if (cells.length > header.cells.length && cells.slice(header.cells.length).some((c) => c.trim()))
      errors.push("Há mais colunas que títulos; confira as aspas e o separador");
    const email = parsed("email", normalizeEmail, "E-mail inválido");
    const phone = parsed("phone", normalizePhone, "Telefone inválido (use DDD e número)");
    if (!get("email") && !get("phone")) errors.push("Falta e-mail ou telefone");
    const stage = parsed("stage", (v) => (isLeadStage(v) ? v : STAGE_BY_NAME.get(key(v))), "Etapa desconhecida");
    const value = parsed(
      "value",
      (v) => {
        const n = parseDecimal(v);
        return n !== null && n >= 0 && n < 1e12 ? Math.round(n * 100) / 100 : null;
      },
      "Valor inválido",
    );
    const past = (v: string) => {
      const d = parseDate(v);
      return d && d.getTime() <= now.getTime() + 86_400_000 && d.getUTCFullYear() >= 2000 ? d : null;
    };
    const receivedAt = parsed("receivedAt", past, "Data de recebimento inválida (use dia/mês/ano)");
    const consentAt = parsed("consentAt", past, "Data do consentimento inválida (use dia/mês/ano)");
    const source = parsed("source", (v) => (isLeadSource(v) ? v : SOURCE_BY_NAME.get(key(v))), "Origem desconhecida");
    for (const k of [email && `e-mail ${email}`, phone && `telefone ${phone}`]) {
      if (!k) continue;
      const first = seen.get(k);
      if (first) errors.push(`${k.split(" ")[0] === "e-mail" ? "E-mail" : "Telefone"} repetido (linha ${first})`);
      else seen.set(k, line);
    }
    return {
      line,
      errors,
      lead: {
        name: limited("name", 200) || "Sem nome",
        email,
        phone,
        source,
        campaign: limited("campaign", 200),
        stage: stage ?? "lead",
        value,
        receivedAt,
        lostReason: limited("lostReason", 300),
        notes: limited("notes", 4000),
        utmSource: limited("utmSource", 200),
        utmMedium: limited("utmMedium", 200),
        utmCampaign: limited("utmCampaign", 200),
        utmTerm: limited("utmTerm", 200),
        utmContent: limited("utmContent", 200),
        consentText: limited("consentText", 1000),
        consentAt,
      },
    };
  });
  return { ok: true, rows, ignored: header.cells.filter((h, i) => h.trim() && !map[i]).map((h) => h.trim()) };
}

/**
 * Célula segura: um valor começando por = + - @, tabulação ou retorno viraria
 * fórmula no Excel e no Google Planilhas; o apóstrofo força texto.
 */
export function csvCell(raw: string): string {
  const v = /^[\s]*[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  return /[";,\n\r\t]|^\s|\s$/.test(v) ? `"${v.replaceAll('"', '""')}"` : v;
}

/** CSV com ; e BOM, que o Excel em português abre direto. */
export function toCsv(rows: string[][]): string {
  return `\ufeff${rows.map((r) => r.map(csvCell).join(";")).join("\r\n")}\r\n`;
}
