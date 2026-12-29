/** Supabase Storage em memória, com as respostas documentadas (400 com o código real no corpo). */
export function fakeSupabaseStorage(opts: { secretKey: string; failFirst?: number; publicBucket?: boolean }) {
  const files = new Map<string, Buffer>();
  const buckets = new Set<string>();
  const calls: string[] = [];
  let failures = opts.failFirst ?? 0;
  const json = (body: unknown, status = 200) => Response.json(body, { status });
  const fetchFake: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    const headers = new Headers(init?.headers);
    const path = url.pathname.replace("/storage/v1", "");
    calls.push(`${method} ${path}`);
    if (failures > 0) {
      failures--;
      return json({ message: "indisponível" }, 503);
    }
    if (headers.get("apikey") !== opts.secretKey || headers.get("authorization") !== `Bearer ${opts.secretKey}`)
      return json({ statusCode: "403", message: "Invalid Compact JWS" }, 400);
    if (path === "/bucket" && method === "POST") {
      const { id } = JSON.parse(String(init?.body)) as { id: string };
      if (buckets.has(id)) return json({ statusCode: "409", message: "The resource already exists" }, 400);
      buckets.add(id);
      return json({ name: id });
    }
    if (path.startsWith("/bucket/")) {
      const id = path.slice(8);
      if (!buckets.has(id)) return json({ statusCode: "404", message: "Bucket not found" }, 400);
      return json({ id, public: opts.publicBucket ?? false });
    }
    if (path.startsWith("/object/list/")) {
      const { prefix, limit, offset } = JSON.parse(String(init?.body)) as Record<string, never>;
      const base = prefix ? `${String(prefix)}/` : "";
      const seen = new Map<string, string | null>();
      for (const k of [...files.keys()].sort()) {
        const inner = k.split("/").slice(1).join("/");
        if (!inner.startsWith(base)) continue;
        const [head, ...rest] = inner.slice(base.length).split("/");
        seen.set(head!, rest.length ? null : "id");
      }
      return json([...seen].map(([name, id]) => ({ name, id })).slice(Number(offset), Number(offset) + Number(limit)));
    }
    const key = path.replace("/object/", "");
    if (method === "POST") {
      files.set(key, Buffer.from(init?.body as Uint8Array));
      return json({ Key: key });
    }
    const data = files.get(key);
    if (!data) return json({ statusCode: "404", message: "Object not found" }, 400);
    if (method === "DELETE") {
      files.delete(key);
      return json({ message: "Successfully deleted" });
    }
    return new Response(new Uint8Array(data));
  };
  return { fetch: fetchFake, files, calls };
}
