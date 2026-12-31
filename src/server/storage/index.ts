import fs from "node:fs/promises";
import path from "node:path";
import { env } from "../env";
import { assertSafeKey, isSafeKey } from "./keys";
import { SupabaseStorageDriver } from "./supabase";

export { assertSafeKey };

/**
 * Armazenamento de arquivos desacoplado: em disco (padrão) ou numa pasta
 * privada do Supabase Storage, para hospedagens que apagam o disco a cada
 * atualização. Os arquivos só saem pelas rotas do sistema, com permissão.
 */
export interface StorageDriver {
  readonly name: string;
  put(key: string, data: Buffer): Promise<void>;
  get(key: string): Promise<Buffer>;
  delete(key: string): Promise<void>;
  /** Todas as chaves guardadas (cópias e mudança de servidor). */
  list(): AsyncIterable<string>;
  healthCheck(): Promise<{ ok: boolean; detail: string }>;
}


export class LocalStorageDriver implements StorageDriver {
  readonly name = "local";
  constructor(private readonly root: string) {}

  private resolve(key: string): string {
    assertSafeKey(key);
    const root = path.resolve(this.root);
    const full = path.resolve(root, key);
    if (!full.startsWith(root + path.sep)) throw new Error("Caminho fora do diretório de armazenamento");
    return full;
  }

  async put(key: string, data: Buffer): Promise<void> {
    const full = this.resolve(key);
    await fs.mkdir(path.dirname(full), { recursive: true });
    const tmp = `${full}.${process.pid}.tmp`;
    await fs.writeFile(tmp, data, { mode: 0o640 });
    await fs.rename(tmp, full);
  }

  async get(key: string): Promise<Buffer> {
    return fs.readFile(this.resolve(key));
  }

  async delete(key: string): Promise<void> {
    await fs.rm(this.resolve(key), { force: true });
  }

  async *list(): AsyncIterable<string> {
    const root = path.resolve(this.root);
    const entries = await fs.readdir(root, { recursive: true, withFileTypes: true }).catch((err: unknown) => {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw err;
    });
    for (const e of entries) {
      if (!e.isFile()) continue;
      const key = path.relative(root, path.join(e.parentPath, e.name)).split(path.sep).join("/");
      if (isSafeKey(key)) yield key;
    }
  }

  async healthCheck(): Promise<{ ok: boolean; detail: string }> {
    try {
      const root = path.resolve(this.root);
      await fs.mkdir(root, { recursive: true });
      const probe = path.join(root, `.health-${process.pid}`);
      await fs.writeFile(probe, "ok");
      await fs.rm(probe, { force: true });
      return { ok: true, detail: `Diretório gravável: ${root}` };
    } catch (err) {
      return { ok: false, detail: `Falha ao gravar no diretório de armazenamento: ${(err as Error).message}` };
    }
  }
}

function createDriver(): StorageDriver {
  const e = env();
  if (e.STORAGE_DRIVER === "local") return new LocalStorageDriver(e.STORAGE_LOCAL_DIR);
  if (!e.SUPABASE_URL || !e.SUPABASE_SECRET_KEY)
    throw new Error("STORAGE_DRIVER=supabase exige SUPABASE_URL e SUPABASE_SECRET_KEY.");
  return new SupabaseStorageDriver({ url: e.SUPABASE_URL, secretKey: e.SUPABASE_SECRET_KEY, bucket: e.SUPABASE_BUCKET });
}

let driver: StorageDriver | undefined;

export function storage(): StorageDriver {
  driver ??= createDriver();
  return driver;
}

/** Usado nos testes para apontar para um diretório temporário. */
export function setStorageDriver(d: StorageDriver | undefined): void {
  driver = d;
}
