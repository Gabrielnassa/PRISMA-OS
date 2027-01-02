import { many, systemCtx, withTx } from "../db";
import { plural } from "@/lib/text";
import { queueEmail } from "./email";
import { copyTarget } from "./file-copies";
import { AI_CHECK, COPY_CHECK, healthChecks } from "./health";
import { notifyUsers } from "./inbox";
import { publicBase } from "./integration-apps";
import { NETWORK_LABELS, type Network } from "./social-accounts";

/**
 * Aviso quando algo para de funcionar: sistema com falha, conta de cliente
 * desconectada, leitura parada. Cada problema avisa uma vez, no sino e por
 * e-mail, lembra depois de alguns dias e avisa quando volta. Se o sistema
 * inteiro sair do ar nada daqui roda: para isso existe /api/health, que um
 * monitor de fora pode acompanhar.
 */

/** Falhas que podem passar sozinhas só avisam se continuarem depois deste prazo. */
const CONFIRM_MINUTES = 10;
const REMIND_DAYS = 3;
/** Leitura de campanhas ou de SEO com erro só vira aviso sem nenhuma leitura boa neste prazo. */
const STALE_HOURS = 24;

interface Problem {
  key: string;
  /** Nulo: só a administração recebe. */
  clientId: string | null;
  title: string;
  detail: string;
  href: string;
  confirm: boolean;
}

const TASK_LABELS: Record<string, string> = {
  manutencao: "Limpeza do sistema",
  campanhas: "Atualização das campanhas",
  seo: "Atualização da busca do Google",
  "historico-posts": "Leitura dos perfis",
  seguidores: "Leitura dos seguidores",
  concorrentes: "Leitura dos concorrentes",
  "copia-arquivos": "Cópia dos arquivos",
  financeiro: "Mensalidades e vencimentos",
  resumo: "Resumo do dia",
};
const PLATFORM_LABELS: Record<string, string> = { meta: "Meta", google: "Google Ads", tiktok: "TikTok Ads" };

/** O que está com falha no servidor; vale para todas as agências. */
async function systemProblems(): Promise<Problem[]> {
  const { checks } = await healthChecks(null);
  const failing = checks.filter((c) => !c.ok && c.name !== AI_CHECK && (c.name !== COPY_CHECK || copyTarget()));
  const tasks = await withTx(systemCtx("alerts.tasks"), (tx) =>
    many<{ key: string; last_error: string }>(
      tx,
      "SELECT key, last_error FROM scheduled_tasks WHERE last_error IS NOT NULL AND key = ANY($1) ORDER BY key",
      [Object.keys(TASK_LABELS)],
    ),
  );
  const copyListed = failing.some((c) => c.name === COPY_CHECK);
  return [
    ...failing.map((c) => ({
      key: `saude:${c.name}`,
      clientId: null,
      title: `${c.name} com falha`,
      detail: c.detail,
      href: "/integracoes",
      confirm: true,
    })),
    ...tasks
      .filter((t) => !(copyListed && t.key === "copia-arquivos"))
      .map((t) => ({
        key: `tarefa:${t.key}`,
        clientId: null,
        title: `${TASK_LABELS[t.key]} não está rodando`,
        detail: t.last_error,
        href: "/integracoes",
        confirm: true,
      })),
  ];
}

const EMAIL_KEY = "email";

async function organizationProblems(organizationId: string): Promise<Problem[]> {
  return withTx(systemCtx("alerts.organization"), async (tx) => {
    const social = await many<{
      id: string;
      client_id: string;
      client: string;
      network: Network;
      last_error: string | null;
    }>(
      tx,
      `SELECT a.id, a.client_id, c.name AS client, a.network, a.last_error FROM social_accounts a JOIN clients c ON c.id = a.client_id
       WHERE a.organization_id = $1 AND a.status = 'reconnect' AND c.status <> 'archived' ORDER BY c.name, a.network`,
      [organizationId],
    );
    const ads = await many<{ id: string; platform: string; last_error: string | null }>(
      tx,
      "SELECT id, platform, last_error FROM ad_connections WHERE organization_id = $1 AND status = 'reconnect' ORDER BY platform",
      [organizationId],
    );
    const search = await many<{ id: string; last_error: string | null }>(
      tx,
      "SELECT id, last_error FROM seo_connections WHERE organization_id = $1 AND status = 'reconnect'",
      [organizationId],
    );
    // Com a conexão caída, o aviso é o da conexão.
    const stale = await many<{ key: string; client_id: string; client: string; what: string; last_error: string }>(
      tx,
      `SELECT 'campanhas:' || a.id AS key, a.client_id, c.name AS client, 'campanhas' AS what, coalesce(a.last_error, '') AS last_error
       FROM ad_accounts a JOIN clients c ON c.id = a.client_id JOIN ad_connections n ON n.id = a.connection_id AND n.status = 'active'
       WHERE a.organization_id = $1 AND NOT a.is_demo AND a.sync_status = 'error' AND c.status <> 'archived'
         AND coalesce(a.last_synced_at, a.created_at) < now() - make_interval(hours => $2)
       UNION ALL
       SELECT 'seo:' || s.id, s.client_id, c.name, 'números da busca', coalesce(s.last_error, '')
       FROM seo_sites s JOIN clients c ON c.id = s.client_id JOIN seo_connections n ON n.id = s.connection_id AND n.status = 'active'
       WHERE s.organization_id = $1 AND NOT s.is_demo AND s.sync_status = 'error' AND c.status <> 'archived'
         AND coalesce(s.last_synced_at, s.created_at) < now() - make_interval(hours => $2)
       ORDER BY 3, 1`,
      [organizationId, STALE_HOURS],
    );
    // O último e-mail a terminar falhou: os próximos avisos também não chegam.
    const mail = await many<{ last_error: string | null; status: string }>(
      tx,
      `SELECT last_error, status FROM jobs WHERE organization_id = $1 AND type = 'email.send' AND finished_at > now() - interval '7 days'
       ORDER BY finished_at DESC LIMIT 1`,
      [organizationId],
    );
    return [
      ...social.map((a) => ({
        key: `rede:${a.id}`,
        clientId: a.client_id,
        title: `${NETWORK_LABELS[a.network]} de ${a.client} desconectou`,
        detail: a.last_error ?? "Conecte a conta de novo. Até lá, as publicações agendadas nela não saem.",
        href: `/clientes/${a.client_id}?aba=redes`,
        confirm: false,
      })),
      ...ads.map((a) => ({
        key: `anuncios:${a.id}`,
        clientId: null,
        title: `Conexão de campanhas (${PLATFORM_LABELS[a.platform] ?? a.platform}) caiu`,
        detail: a.last_error ?? "Conecte de novo. Até lá, os números das campanhas não atualizam.",
        href: "/integracoes#campanhas",
        confirm: false,
      })),
      ...search.map((s) => ({
        key: `busca:${s.id}`,
        clientId: null,
        title: "Conexão com o Search Console caiu",
        detail: s.last_error ?? "Conecte de novo. Até lá, os números da busca não atualizam.",
        href: "/integracoes#seo",
        confirm: false,
      })),
      ...stale.map((s) => ({
        key: s.key,
        clientId: s.client_id,
        title: `${s.what === "campanhas" ? "Campanhas" : "Busca"} de ${s.client} sem atualizar há mais de um dia`,
        detail: s.last_error || `Não foi possível ler ${s.what}.`,
        href: `/clientes/${s.client_id}?aba=${s.what === "campanhas" ? "trafego" : "resultados"}`,
        confirm: false,
      })),
      ...(mail[0]?.status === "failed"
        ? [
            {
              key: EMAIL_KEY,
              clientId: null,
              title: "Os e-mails não estão saindo",
              detail: mail[0].last_error ?? "Confira os dados do servidor de e-mail.",
              href: "/integracoes",
              confirm: false,
            },
          ]
        : []),
    ];
  });
}

interface Person {
  id: string;
  name: string;
  email: string;
  admin: boolean;
  clients: string[];
}

async function peopleOf(organizationId: string): Promise<Person[]> {
  return withTx(systemCtx("alerts.people"), (tx) =>
    many<Person>(
      tx,
      `SELECT u.id, u.name, u.email, m.role IN ('owner', 'admin') AS admin,
              ARRAY(SELECT ca.client_id FROM client_access ca WHERE ca.user_id = u.id AND ca.organization_id = $1) AS clients
       FROM memberships m JOIN users u ON u.id = m.user_id AND u.is_active
       WHERE m.organization_id = $1 AND m.deactivated_at IS NULL AND m.role IN ('owner', 'admin', 'editor')`,
      [organizationId],
    ),
  );
}

type Solved = { key: string; client_id: string | null; title: string };

async function tell(organizationId: string, news: Problem[], solved: Solved[], mailWorks: boolean): Promise<void> {
  const url = (path: string) => `${publicBase().url ?? ""}${path}`;
  for (const p of await peopleOf(organizationId)) {
    const sees = (clientId: string | null) => p.admin || (clientId !== null && p.clients.includes(clientId));
    const bad = news.filter((n) => sees(n.clientId));
    const good = solved.filter((s) => sees(s.client_id));
    for (const n of bad)
      await notifyUsers(organizationId, [p.id], { kind: "alert.open", title: n.title, body: n.detail, href: n.href });
    for (const s of good)
      await notifyUsers(organizationId, [p.id], { kind: "alert.solved", title: `Resolvido: ${s.title}` });
    if (!mailWorks || (!bad.length && !good.length)) continue;
    await queueEmail(organizationId, {
      to: [p.email],
      subject: bad.length
        ? bad.length === 1
          ? bad[0]!.title
          : `${plural(bad.length, "problema", "problemas")} no PRISMA`
        : good.length === 1
          ? `Resolvido: ${good[0]!.title}`
          : `${plural(good.length, "problema resolvido", "problemas resolvidos")} no PRISMA`,
      text: [
        `Olá, ${p.name.split(" ")[0]}.`,
        ...bad.map((n) => `${n.title}\n${n.detail}\n${url(n.href)}`),
        ...(good.length ? [`Voltou a funcionar:\n${good.map((s) => `- ${s.title}`).join("\n")}`] : []),
      ].join("\n\n"),
    });
  }
}

/** Compara os problemas de agora com os já conhecidos e diz o que avisar. */
async function register(
  organizationId: string,
  problems: Problem[],
  now: Date,
): Promise<{ news: Problem[]; solved: Solved[] }> {
  return withTx(systemCtx("alerts.register"), async (tx) => {
    const solved = await many<Solved & { told: boolean }>(
      tx,
      `DELETE FROM open_alerts WHERE organization_id = $1 AND NOT (key = ANY($2))
       RETURNING key, client_id, title, notified_at IS NOT NULL AS told`,
      [organizationId, problems.map((p) => p.key)],
    );
    const news: Problem[] = [];
    for (const p of problems) {
      const at = now.toISOString();
      await tx.query(
        `INSERT INTO open_alerts (organization_id, key, client_id, title, first_seen_at) VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (organization_id, key) DO UPDATE SET title = EXCLUDED.title`,
        [organizationId, p.key, p.clientId, p.title.slice(0, 300), at],
      );
      const due = await tx.query(
        `UPDATE open_alerts SET notified_at = $3
         WHERE organization_id = $1 AND key = $2
           AND CASE WHEN notified_at IS NULL THEN first_seen_at <= $3::timestamptz - make_interval(mins => $4)
                    ELSE notified_at <= $3::timestamptz - make_interval(days => $5) END`,
        [organizationId, p.key, at, p.confirm ? CONFIRM_MINUTES : 0, REMIND_DAYS],
      );
      if (due.rowCount) news.push(p);
    }
    return { news, solved: solved.filter((s) => s.told) };
  });
}

/** Tarefa a cada 15 minutos. */
export async function checkAlerts(now = new Date()): Promise<Record<string, unknown>> {
  const system = await systemProblems();
  const orgs = await withTx(systemCtx("alerts.organizations"), (tx) =>
    many<{ id: string }>(
      tx,
      `SELECT o.id FROM organizations o
       WHERE EXISTS (SELECT 1 FROM memberships m WHERE m.organization_id = o.id AND m.deactivated_at IS NULL) ORDER BY o.id`,
    ),
  );
  let open = 0;
  let sent = 0;
  for (const { id } of orgs) {
    const problems = [...system, ...(await organizationProblems(id))];
    const { news, solved } = await register(id, problems, now);
    open += problems.length;
    sent += news.length + solved.length;
    if (news.length || solved.length) await tell(id, news, solved, !problems.some((p) => p.key === EMAIL_KEY));
  }
  return { open, sent };
}
