import crypto from "node:crypto";
import { assertSafeKey, isSafeKey } from "./keys";
import type { StorageDriver } from "./index";

const sha = (data: crypto.BinaryLike) => crypto.createHash("sha256").update(data).digest("hex");
const hmac = (key: crypto.BinaryLike, data: string) => crypto.createHmac("sha256", key).update(data).digest();
const encode = (s: string) =>
  encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
const unescapeXml = (s: string) =>
  s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");

export interface S3Options {
  /** Ex.: https://CONTA.r2.cloudflarestorage.com */
  endpoint: string;
  region: string;
  bucket: string;
  keyId: string;
  secret: string;
  fetch?: typeof fetch;
}

/** Assinatura "AWS Signature V4", aceita por todos os serviços compatíveis com S3. */
export function signS3(
  o: Pick<S3Options, "region" | "keyId" | "secret">,
  method: string,
  url: URL,
  bodyHash: string,
  now: Date,
): Record<string, string> {
  const stamp = now.toISOString().replace(/[-:]|\.\d{3}/g, "");
  const day = stamp.slice(0, 8);
  const headers: Record<string, string> = {
    host: url.host,
    "x-amz-content-sha256": bodyHash,
    "x-amz-date": stamp,
  };
  const names = Object.keys(headers).sort();
  const query = [...url.searchParams]
    .map(([k, v]) => `${encode(k)}=${encode(v)}`)
    .sort()
    .join("&");
  const canonical = [
    method,
    url.pathname,
    query,
    ...names.map((n) => `${n}:${headers[n]}`),
    "",
    names.join(";"),
    bodyHash,
  ].join("\n");
  const scope = `${day}/${o.region}/s3/aws4_request`;
  const key = hmac(hmac(hmac(hmac(`AWS4${o.secret}`, day), o.region), "s3"), "aws4_request");
  const signature = hmac(key, ["AWS4-HMAC-SHA256", stamp, scope, sha(canonical)].join("\n")).toString("hex");
  return {
    "x-amz-content-sha256": bodyHash,
    "x-amz-date": stamp,
    authorization: `AWS4-HMAC-SHA256 Credential=${o.keyId}/${scope}, SignedHeaders=${names.join(";")}, Signature=${signature}`,
  };
}

/** Pasta (bucket) privada num serviço compatível com S3: Cloudflare R2, Backblaze B2, Amazon S3. */
export class S3StorageDriver implements StorageDriver {
  readonly name = "s3";
  constructor(private readonly opts: S3Options) {}

  private async call(
    method: string,
    key: string,
    action: string,
    o: { query?: Record<string, string>; body?: Buffer; ok?: number[] } = {},
  ): Promise<Response> {
    const url = new URL(
      `${this.opts.endpoint.replace(/\/+$/, "")}/${this.opts.bucket}${key ? `/${key.split("/").map(encode).join("/")}` : ""}`,
    );
    // O mesmo texto codificado vai no endereço e na assinatura ("+" e "%20" não são iguais para o S3).
    const query = Object.entries(o.query ?? {})
      .map(([k, v]) => `${encode(k)}=${encode(v)}`)
      .sort()
      .join("&");
    if (query) url.search = `?${query}`;
    const hash = sha(o.body ?? "");
    for (let attempt = 1; ; attempt++) {
      let res: Response | null = null;
      let failure: string;
      try {
        res = await (this.opts.fetch ?? fetch)(url, {
          method,
          headers: signS3(this.opts, method, url, hash, new Date()),
          body: o.body ? new Uint8Array(o.body) : undefined,
          signal: AbortSignal.timeout(120_000),
        });
        if (res.ok || o.ok?.includes(res.status)) return res;
        const code = /<Code>([^<]{1,80})<\/Code>/.exec(await res.text().catch(() => ""))?.[1];
        failure = `HTTP ${res.status}${code ? `: ${code}` : ""}`;
      } catch (err) {
        failure = (err as Error).message;
      }
      if ((res && res.status < 500 && res.status !== 429) || attempt >= 3)
        throw new Error(`Falha ao ${action} na cópia de segurança (${failure})`);
      await new Promise((r) => setTimeout(r, 300 * 2 ** (attempt - 1)));
    }
  }

  async put(key: string, data: Buffer): Promise<void> {
    assertSafeKey(key);
    await this.call("PUT", key, "gravar o arquivo", { body: data });
  }

  async get(key: string): Promise<Buffer> {
    assertSafeKey(key);
    return Buffer.from(await (await this.call("GET", key, "ler o arquivo")).arrayBuffer());
  }

  async delete(key: string): Promise<void> {
    assertSafeKey(key);
    await this.call("DELETE", key, "apagar o arquivo", { ok: [404] });
  }

  async *list(): AsyncIterable<string> {
    let token = "";
    do {
      const query: Record<string, string> = { "list-type": "2", ...(token ? { "continuation-token": token } : {}) };
      const xml = await (await this.call("GET", "", "listar os arquivos", { query })).text();
      for (const m of xml.matchAll(/<Key>([^<]+)<\/Key>/g)) {
        const key = unescapeXml(m[1]!);
        if (isSafeKey(key)) yield key;
      }
      token = unescapeXml(/<NextContinuationToken>([^<]+)</.exec(xml)?.[1] ?? "");
    } while (token);
  }

  async healthCheck(): Promise<{ ok: boolean; detail: string }> {
    try {
      await this.call("GET", "", "abrir a pasta", { query: { "list-type": "2", "max-keys": "1" } });
      return { ok: true, detail: `Pasta "${this.opts.bucket}" acessível.` };
    } catch (err) {
      return { ok: false, detail: (err as Error).message };
    }
  }
}
