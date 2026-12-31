import { assertSafeKey, isSafeKey } from "./keys";
import type { StorageDriver } from "./index";

const MIME: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
  svg: "image/svg+xml",
  mp4: "video/mp4",
  mov: "video/quicktime",
  pdf: "application/pdf",
};

/** Arquivos pequenos lidos com frequência (miniaturas, logotipos) ficam em memória. */
const CACHE_TOTAL_BYTES = 48 * 1024 * 1024;
const CACHE_ITEM_BYTES = 3 * 1024 * 1024;

/**
 * Supabase Storage pela API HTTP oficial, com a chave secreta do projeto. A
 * pasta (bucket) é privada: nenhum arquivo tem endereço público, tudo passa
 * pelas rotas do sistema.
 */
export class SupabaseStorageDriver implements StorageDriver {
  readonly name = "supabase";
  private readonly base: string;
  private readonly cache = new Map<string, Buffer>();
  private cached = 0;

  constructor(
    private readonly opts: {
      url: string;
      secretKey: string;
      bucket: string;
      fetch?: typeof fetch;
      timeoutMs?: number;
    },
  ) {
    this.base = `${opts.url.replace(/\/+$/, "")}/storage/v1`;
  }

  private async call(
    path: string,
    init: RequestInit & { headers?: Record<string, string> },
    action: string,
    okStatus: number[] = [],
  ): Promise<Response> {
    const attempts = 3;
    for (let i = 1; ; i++) {
      let res: Response | null = null;
      let failure = "";
      try {
        res = await (this.opts.fetch ?? fetch)(`${this.base}${path}`, {
          ...init,
          signal: AbortSignal.timeout(this.opts.timeoutMs ?? 120_000),
          headers: { apikey: this.opts.secretKey, authorization: `Bearer ${this.opts.secretKey}`, ...init.headers },
        });
        if (res.ok || okStatus.includes(res.status)) return res;
        const body = (await res.json().catch(() => ({}))) as { message?: string; statusCode?: string };
        // O Storage responde 400 com o código real no corpo (ex.: 404, 409).
        if (body.statusCode && okStatus.includes(Number(body.statusCode))) return res;
        failure = `HTTP ${body.statusCode ?? res.status}${body.message ? `: ${body.message.slice(0, 200)}` : ""}`;
        if (Number(body.statusCode ?? res.status) === 413)
          throw new Error(
            "O arquivo passa do tamanho aceito pelo Supabase. Aumente o limite em Storage > Settings (o plano gratuito vai até 50 MB).",
          );
      } catch (err) {
        if (res) throw err;
        failure = (err as Error).message;
      }
      const retryable = !res || res.status >= 500 || res.status === 429;
      if (!retryable || i >= attempts) throw new Error(`Falha ao ${action} no Supabase Storage (${failure})`);
      await new Promise((r) => setTimeout(r, 300 * 2 ** (i - 1)));
    }
  }

  private objectPath(key: string): string {
    assertSafeKey(key);
    return `/object/${this.opts.bucket}/${key}`;
  }

  private forget(key: string): void {
    const old = this.cache.get(key);
    if (!old) return;
    this.cached -= old.length;
    this.cache.delete(key);
  }

  /** `publish/` é regravado com o mesmo nome por outro processo: nunca fica em memória. */
  private remember(key: string, data: Buffer): void {
    if (data.length > CACHE_ITEM_BYTES || key.startsWith("publish/")) return;
    this.forget(key);
    this.cache.set(key, data);
    this.cached += data.length;
    for (const oldest of this.cache.keys()) {
      if (this.cached <= CACHE_TOTAL_BYTES) break;
      this.forget(oldest);
    }
  }

  async put(key: string, data: Buffer): Promise<void> {
    const ext = key.split(".").pop() ?? "";
    await this.call(
      this.objectPath(key),
      {
        method: "POST",
        headers: { "content-type": MIME[ext] ?? "application/octet-stream", "x-upsert": "true" },
        body: new Uint8Array(data),
      },
      "gravar o arquivo",
    );
    this.forget(key);
  }

  async get(key: string): Promise<Buffer> {
    const hit = this.cache.get(key);
    if (hit) {
      this.cache.delete(key);
      this.cache.set(key, hit);
      return hit;
    }
    const res = await this.call(this.objectPath(key), { method: "GET" }, "ler o arquivo");
    const data = Buffer.from(await res.arrayBuffer());
    this.remember(key, data);
    return data;
  }

  async delete(key: string): Promise<void> {
    await this.call(this.objectPath(key), { method: "DELETE" }, "apagar o arquivo", [404]);
    this.forget(key);
  }

  async *list(): AsyncIterable<string> {
    const pending = [""];
    const pageSize = 500;
    while (pending.length) {
      const prefix = pending.pop()!;
      for (let offset = 0; ; offset += pageSize) {
        const res = await this.call(
          `/object/list/${this.opts.bucket}`,
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ prefix, limit: pageSize, offset, sortBy: { column: "name", order: "asc" } }),
          },
          "listar os arquivos",
        );
        const page = (await res.json()) as Array<{ name: string; id: string | null }>;
        for (const item of page) {
          const full = prefix ? `${prefix}/${item.name}` : item.name;
          if (item.id === null) pending.push(full);
          else if (isSafeKey(full)) yield full;
        }
        if (page.length < pageSize) break;
      }
    }
  }

  /** Cria a pasta privada, se ainda não existir. */
  async ensureBucket(): Promise<void> {
    await this.call(
      "/bucket",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id: this.opts.bucket, name: this.opts.bucket, public: false }),
      },
      "criar a pasta",
      [409],
    );
  }

  async healthCheck(): Promise<{ ok: boolean; detail: string }> {
    try {
      const res = await this.call(`/bucket/${this.opts.bucket}`, { method: "GET" }, "abrir a pasta");
      const bucket = (await res.json()) as { public?: boolean };
      if (bucket.public)
        return {
          ok: false,
          detail: `A pasta "${this.opts.bucket}" está pública. Deixe-a privada em Storage, no Supabase.`,
        };
      return { ok: true, detail: `Pasta privada "${this.opts.bucket}" no Supabase.` };
    } catch (err) {
      return { ok: false, detail: (err as Error).message };
    }
  }
}
