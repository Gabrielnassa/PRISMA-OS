import { afterEach, beforeEach, describe, expect, it } from "vitest";
import sharp from "sharp";
import { createClient } from "../../src/server/services/clients";
import { uploadMedia } from "../../src/server/services/media";
import { newOrg } from "./helpers";
import { many, systemCtx, withTx } from "../../src/server/db";
import { setStorageDriver, type StorageDriver } from "../../src/server/storage";
import { copyHealth, copyNewFiles, restoreFiles, setCopyTarget } from "../../src/server/services/file-copies";

class Memory implements StorageDriver {
  readonly name = "memoria";
  files = new Map<string, Buffer>();
  puts = 0;
  broken = false;
  async put(key: string, data: Buffer) {
    if (this.broken) throw new Error("disco cheio");
    this.puts++;
    this.files.set(key, data);
  }
  async get(key: string) {
    const f = this.files.get(key);
    if (!f) throw new Error("não existe");
    return f;
  }
  async delete(key: string) {
    this.files.delete(key);
  }
  async *list() {
    yield* [...this.files.keys()];
  }
  async healthCheck() {
    return { ok: true, detail: "" };
  }
}

let main: Memory;
let copy: Memory;
const DAY = 86_400_000;

beforeEach(async () => {
  main = new Memory();
  copy = new Memory();
  setStorageDriver(main);
  setCopyTarget(copy);
  await withTx(systemCtx("teste"), (tx) => tx.query("DELETE FROM file_copies"));
});
afterEach(() => {
  setStorageDriver(undefined);
  setCopyTarget(undefined);
});

describe("cópia dos arquivos", () => {
  it("copia só o que é novo e ignora as imagens temporárias", async () => {
    main.files.set("org/a.png", Buffer.from("a"));
    main.files.set("publish/x/1.jpg", Buffer.from("t"));
    expect(await copyNewFiles()).toMatchObject({ copied: 1, left: 0 });
    main.files.set("org/b.mp4", Buffer.from("bb"));
    expect(await copyNewFiles()).toMatchObject({ copied: 1 });
    expect(copy.puts).toBe(2);
    expect([...copy.files.keys()].sort()).toEqual(["org/a.png", "org/b.mp4"]);
  });

  it("guarda por 30 dias o que foi apagado, e uma volta cancela a contagem", async () => {
    main.files.set("org/a.png", Buffer.from("a"));
    main.files.set("org/b.png", Buffer.from("b"));
    const t0 = new Date();
    await copyNewFiles(t0);
    main.files.delete("org/a.png");
    main.files.delete("org/b.png");
    await copyNewFiles(t0);
    main.files.set("org/b.png", Buffer.from("b"));
    await copyNewFiles(new Date(t0.getTime() + 29 * DAY));
    expect(copy.files.size).toBe(2);
    expect(await copyNewFiles(new Date(t0.getTime() + 31 * DAY))).toMatchObject({ removed: 1 });
    expect([...copy.files.keys()]).toEqual(["org/b.png"]);
  });

  it("arquivo perdido (ainda em Arquivos) nunca sai da cópia, vira aviso e é restaurado", async () => {
    const { owner } = await newOrg();
    const { id: clientId } = await createClient(owner, { name: "Coli Loterias" });
    const png = async (r: number) =>
      sharp({ create: { width: 40, height: 40, channels: 3, background: { r, g: 90, b: 90 } } })
        .png()
        .toBuffer();
    await uploadMedia(owner, clientId, { filename: "foto.png", data: await png(10) }, { altText: "" });
    await uploadMedia(owner, clientId, { filename: "outra.png", data: await png(200) }, { altText: "" });
    main.files.set("org/apagado.png", Buffer.from("x"));
    await copyNewFiles();
    const [lost, kept] = [...main.files.keys()];
    main.files.delete(lost!);
    main.files.delete("org/apagado.png");
    main.files.set(kept!, Buffer.from("versão atual"));

    await expect(copyNewFiles()).rejects.toThrow(/1 arquivo sumiu/);
    await expect(copyNewFiles(new Date(Date.now() + 60 * DAY))).rejects.toThrow(/restaurar/);
    expect([...copy.files.keys()].sort()).toEqual([lost!, kept!].sort());

    expect(await restoreFiles(copy)).toEqual({ restored: 1, kept: 1 });
    expect(main.files.get(kept!)!.toString()).toBe("versão atual");
    expect(await copyNewFiles()).toMatchObject({ copied: 0 });
  });

  it("não traz de volta o que foi apagado de propósito", async () => {
    main.files.set("org/a.png", Buffer.from("a"));
    await copyNewFiles();
    main.files.delete("org/a.png");
    await copyNewFiles();
    expect(await restoreFiles(copy)).toEqual({ restored: 0, kept: 0 });
  });

  it("falha na gravação aparece e o arquivo é tentado de novo", async () => {
    main.files.set("org/a.png", Buffer.from("a"));
    copy.broken = true;
    await expect(copyNewFiles()).rejects.toThrow(/disco cheio/);
    expect(await withTx(systemCtx("teste"), (tx) => many(tx, "SELECT 1 FROM file_copies"))).toHaveLength(0);
    copy.broken = false;
    expect(await copyNewFiles()).toMatchObject({ copied: 1 });
  });

  it("sem destino, não copia e a saúde explica", async () => {
    setCopyTarget(null);
    expect(await copyNewFiles()).toEqual({ configured: false });
    expect(await copyHealth()).toMatchObject({
      ok: false,
      detail: expect.stringContaining("Não configurada") as string,
    });
  });
});
