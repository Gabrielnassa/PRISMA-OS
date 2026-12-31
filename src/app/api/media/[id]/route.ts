import { apiAuth, jsonError } from "@/server/http";
import { getMediaFile } from "@/server/services/media";

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const auth = await apiAuth();
    const { id } = await params;
    const file = await getMediaFile(auth, id);
    const download = new URL(request.url).searchParams.get("download") === "1";
    const headers = new Headers({
      "content-type": file.mimeType,
      "content-length": String(file.data.length),
      "accept-ranges": "bytes",
      "cache-control": "private, max-age=300",
      "x-content-type-options": "nosniff",
      "content-disposition": `${download ? "attachment" : "inline"}; filename*=UTF-8''${encodeURIComponent(file.filename)}`,
    });
    // SVG enviado por usuários nunca executa scripts no domínio da aplicação.
    if (file.mimeType === "image/svg+xml")
      headers.set("content-security-policy", "default-src 'none'; style-src 'unsafe-inline'; sandbox");
    // O Safari só toca vídeo quando o servidor entrega por partes.
    const range = /^bytes=(\d*)-(\d*)$/.exec(request.headers.get("range") ?? "");
    if (range && (range[1] || range[2])) {
      const size = file.data.length;
      const start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
      const end = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
      if (start > end) return new Response(null, { status: 416, headers: { "content-range": `bytes */${size}` } });
      headers.set("content-range", `bytes ${start}-${end}/${size}`);
      headers.set("content-length", String(end - start + 1));
      return new Response(new Uint8Array(file.data.subarray(start, end + 1)), { status: 206, headers });
    }
    return new Response(new Uint8Array(file.data), { headers });
  } catch (err) {
    return jsonError(err);
  }
}
