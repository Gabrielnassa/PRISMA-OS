import { many, maybeOne, systemCtx, withTx } from "../db";
import type { AuthContext } from "../auth/types";
import { workerAuth } from "../jobs/worker-auth";
import { AGENCY_TIME_ZONE } from "@/lib/schedule-time";
import { dateInTimeZone } from "@/lib/ads/dates";
import type { Finding } from "@/lib/consultant/findings";
import { plural } from "@/lib/text";
import { assessAll, type ClientAssessment } from "./consultant";
import { queueEmail } from "./email";
import { notifyUsers } from "./inbox";
import { publicBase } from "./integration-apps";

/**
 * Resumo automático das observações do Consultor (regras, sem IA e sem custo).
 * Segunda: a semana inteira, no sino e por e-mail. Terça a sexta: só o que
 * ficou ruim desde o último aviso, no sino. Cada pessoa recebe só os clientes
 * que acessa; quem não tem nada pendente não recebe nada.
 */

interface Attention {
  client: ClientAssessment;
  finding: Finding;
}

/** O que está ruim em todos os clientes, na ordem de quem mais precisa. */
export const badFindings = (all: ClientAssessment[]): Attention[] =>
  all.flatMap((client) => client.findings.filter((f) => f.tone === "ruim").map((finding) => ({ client, finding })));

const keyOf = (a: Attention) => `${a.client.clientId}:${a.finding.id}`;
const line = (a: Attention) => `${a.client.clientName}: ${a.finding.title}`;

function weeklyEmail(auth: AuthContext, all: ClientAssessment[]): string {
  const url = (path: string) => `${publicBase().url ?? ""}${path}`;
  const blocks = all
    .filter((c) => c.counts.ruim || c.counts.melhorar)
    .map((c) =>
      [
        `${c.clientName}`,
        ...c.findings
          .filter((f) => f.tone !== "bom")
          .slice(0, 5)
          .map((f) => `- ${f.title}. ${f.detail}${f.action ? ` ${f.action}` : ""}`),
        url(`/consultor?cliente=${c.clientId}`),
      ].join("\n"),
    );
  const fine = all.filter((c) => !c.counts.ruim && !c.counts.melhorar).map((c) => c.clientName);
  return [
    `Olá, ${auth.userName.split(" ")[0]}. Este é o começo da semana dos clientes que você acompanha.`,
    ...blocks,
    fine.length ? `Em dia: ${fine.join(", ")}.` : "",
  ]
    .filter(Boolean)
    .join("\n\n");
}

async function digestFor(auth: AuthContext, weekly: boolean, now: Date): Promise<boolean> {
  const all = await assessAll(auth, now);
  const bad = badFindings(all);
  const keys = bad.map(keyOf);
  const seen = await withTx(systemCtx("digest.state"), async (tx) => {
    const before = await maybeOne<{ finding_keys: string[] }>(
      tx,
      "SELECT finding_keys FROM digest_state WHERE organization_id = $1 AND user_id = $2",
      [auth.organizationId, auth.userId],
    );
    await tx.query(
      `INSERT INTO digest_state (organization_id, user_id, finding_keys) VALUES ($1, $2, $3)
       ON CONFLICT (organization_id, user_id) DO UPDATE SET finding_keys = EXCLUDED.finding_keys, updated_at = now()`,
      [auth.organizationId, auth.userId, keys],
    );
    return new Set(before?.finding_keys ?? []);
  });
  const improvable = all.some((c) => c.counts.melhorar > 0);
  const news = weekly ? bad : bad.filter((a) => !seen.has(keyOf(a)));
  if (!news.length && !(weekly && improvable)) return false;
  const clients = new Set(news.map((a) => a.client.clientId)).size;
  await notifyUsers(auth.organizationId, [auth.userId], {
    kind: weekly ? "digest.weekly" : "digest.daily",
    title: news.length
      ? `${weekly ? "Semana" : "Novo hoje"}: ${plural(news.length, "ponto ruim", "pontos ruins")} em ${plural(clients, "cliente", "clientes")}`
      : "Semana: nada ruim, mas há o que melhorar",
    body: news.slice(0, 5).map(line).join(" · "),
    href: "/consultor",
  });
  if (weekly)
    await queueEmail(auth.organizationId, {
      to: [auth.email],
      subject: `Resumo da semana: ${news.length ? plural(news.length, "ponto ruim", "pontos ruins") : "nada ruim"}`,
      text: weeklyEmail(auth, all),
    });
  return true;
}

export async function sendDigests(now = new Date()): Promise<Record<string, unknown>> {
  const weekday = new Date(`${dateInTimeZone(now, AGENCY_TIME_ZONE)}T12:00:00Z`).getUTCDay();
  if (weekday === 0 || weekday === 6) return { sent: 0 };
  const people = await withTx(systemCtx("digest.people"), (tx) =>
    many<{ organization_id: string; user_id: string }>(
      tx,
      `SELECT m.organization_id, m.user_id FROM memberships m JOIN users u ON u.id = m.user_id AND u.is_active
       WHERE m.deactivated_at IS NULL ORDER BY m.organization_id, m.user_id`,
    ),
  );
  let sent = 0;
  let failed = 0;
  for (const p of people) {
    try {
      const auth = await workerAuth(p.organization_id, p.user_id);
      if (auth && (await digestFor(auth, weekday === 1, now))) sent++;
    } catch (err) {
      // Um erro com uma pessoa não tira o resumo das outras.
      failed++;
      console.error(JSON.stringify({ level: "error", msg: "digest.failed", error: (err as Error).message }));
    }
  }
  return { sent, failed };
}
