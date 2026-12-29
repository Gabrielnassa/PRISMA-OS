/** E-mail e telefone: validação, formato guardado (sem repetição por formato diferente) e máscara. */

const EMAIL = /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[^\s@<>"',;.]{2,}$/;

/** E-mail em minúsculas, ou `null` se não parecer um e-mail. */
export function normalizeEmail(raw: string): string | null {
  const v = raw.trim().toLowerCase();
  return v.length <= 254 && EMAIL.test(v) ? v : null;
}

/**
 * Telefone só com dígitos e código do país. Números de 10 ou 11 dígitos sem
 * código são do Brasil (55); com "+" ou "00" vale o país informado.
 */
export function normalizePhone(raw: string): string | null {
  const v = raw.trim();
  if (!/^[+\d\s().\-/]+$/.test(v)) return null;
  let d = v.replace(/\D/g, "");
  if (v.startsWith("+") || d.startsWith("00")) {
    d = d.replace(/^00/, "");
    return d.length >= 8 && d.length <= 15 ? d : null;
  }
  d = d.replace(/^0+/, "");
  if (d.length === 10 || d.length === 11) return `55${d}`;
  if ((d.length === 12 || d.length === 13) && d.startsWith("55")) return d;
  return null;
}

export function formatPhone(digits: string | null): string {
  if (!digits) return "";
  const br = /^55(\d{2})(\d{4,5})(\d{4})$/.exec(digits);
  return br ? `(${br[1]}) ${br[2]}-${br[3]}` : `+${digits}`;
}

/** "ana@empresa.com" → "a•••@empresa.com". */
export function maskEmail(email: string | null): string | null {
  if (!email) return null;
  const [user = "", domain = ""] = email.split("@");
  return `${user.slice(0, 1)}•••@${domain}`;
}

/** Só os dois últimos dígitos ficam visíveis. */
export function maskPhone(digits: string | null): string | null {
  return digits ? `•••• ••${digits.slice(-2)}` : null;
}
