import type pg from "pg";

/**
 * Configuração de conexão a partir da URL. Com DATABASE_CA_CERT (certificado
 * baixado do painel do banco gerenciado, em PEM ou base64), a conexão é
 * criptografada e o certificado do servidor é conferido.
 */
export function pgConfig(url: string, ca = process.env.DATABASE_CA_CERT): pg.ClientConfig {
  const pem = readCertificate(ca);
  if (!pem) return { connectionString: url };
  const u = new URL(url);
  // Parâmetros de SSL da URL substituiriam o certificado informado.
  for (const p of ["sslmode", "sslrootcert", "sslcert", "sslkey", "uselibpqcompat"]) u.searchParams.delete(p);
  return { connectionString: u.toString(), ssl: { ca: pem, rejectUnauthorized: true } };
}

export function readCertificate(raw: string | undefined): string | null {
  const value = raw?.trim();
  if (!value) return null;
  const pem = value.includes("-----BEGIN")
    ? value.replace(/\\n/g, "\n")
    : Buffer.from(value, "base64").toString("utf8").trim();
  if (!pem.includes("-----BEGIN CERTIFICATE-----"))
    throw new Error("DATABASE_CA_CERT não é um certificado: cole o conteúdo do arquivo .crt inteiro ou em base64.");
  return pem;
}
