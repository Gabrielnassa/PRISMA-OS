import { apiAuth, jsonError } from "@/server/http";
import { exportLeadsCsv } from "@/server/services/lead-csv";

/** CSV com todos os leads de um cliente (quem cuida de leads; a exportação fica no histórico). */
export async function GET(request: Request) {
  try {
    const auth = await apiAuth();
    const { filename, csv } = await exportLeadsCsv(auth, new URL(request.url).searchParams.get("cliente") ?? "");
    return new Response(csv, {
      headers: {
        "content-type": "text/csv; charset=utf-8",
        "content-disposition": `attachment; filename="${filename}"`,
        "cache-control": "no-store",
      },
    });
  } catch (err) {
    return jsonError(err);
  }
}
