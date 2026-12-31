import { describe, expect, it } from "vitest";
import { S3StorageDriver, signS3 } from "../../src/server/storage/s3";

const EMPTY = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
const example = {
  region: "us-east-1",
  keyId: "AKIAIOSFODNN7EXAMPLE",
  secret: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
};

describe("cópia em serviço compatível com S3", () => {
  it("assina como no exemplo oficial da Amazon (listar objetos)", () => {
    const h = signS3(
      example,
      "GET",
      new URL("https://examplebucket.s3.amazonaws.com/?max-keys=2&prefix=J"),
      EMPTY,
      new Date("2013-05-24T00:00:00Z"),
    );
    expect(h.authorization).toBe(
      "AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request, SignedHeaders=host;x-amz-content-sha256;x-amz-date, Signature=34b48302e7b5fa45bde8084f4b7868a86f0a534bc59db6670ed5711ef69dc6f7",
    );
  });

  it("lista em páginas, grava, e mostra o código do erro sem a chave", async () => {
    const calls: string[] = [];
    const fake = (async (input: URL, init: RequestInit) => {
      calls.push(`${init.method} ${input.pathname}${input.search}`);
      if (init.method === "PUT") return new Response("<Error><Code>AccessDenied</Code></Error>", { status: 403 });
      const second = input.searchParams.get("continuation-token");
      return new Response(
        second
          ? "<R><Contents><Key>org/b.png</Key></Contents></R>"
          : "<R><Contents><Key>org/a.png</Key></Contents><Contents><Key>../fora.png</Key></Contents><NextContinuationToken>x+/=&amp;1</NextContinuationToken></R>",
      );
    }) as unknown as typeof fetch;
    const s3 = new S3StorageDriver({
      ...example,
      endpoint: "https://conta.exemplo.com/",
      bucket: "copia",
      fetch: fake,
    });
    const keys: string[] = [];
    for await (const k of s3.list()) keys.push(k);
    expect(keys).toEqual(["org/a.png", "org/b.png"]);
    expect(calls[1]).toBe("GET /copia?continuation-token=x%2B%2F%3D%261&list-type=2");
    const err = await s3.put("org/a.png", Buffer.from("a")).catch((e: Error) => e);
    expect((err as Error).message).toContain("AccessDenied");
    expect((err as Error).message).not.toContain(example.secret);
    await expect(s3.get("../segredo.png")).rejects.toThrow(/inválida/);
  });
});
