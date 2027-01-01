import { many, systemCtx, withTx } from "../db";
import type { AuthContext } from "../auth/types";
import { publicBase } from "./integration-apps";
import { queueEmail } from "./email";
import { approversOf, notifyUsers } from "./inbox";

/**
 * Avisos por e-mail para a equipe. Só saem com o e-mail (SMTP) configurado
 * em Integrações; falhar aqui nunca desfaz a ação que gerou o aviso.
 */

const link = (path: string) => `${publicBase().url ?? ""}${path}`;

async function safe(fn: () => Promise<unknown>): Promise<void> {
  try {
    await fn();
  } catch (err) {
    console.error(JSON.stringify({ level: "warn", msg: "notification.failed", error: (err as Error).message }));
  }
}

async function emailsOf(organizationId: string, userIds: string[]): Promise<string[]> {
  if (userIds.length === 0) return [];
  return withTx(systemCtx("notify.recipients"), async (tx) =>
    (
      await many<{ email: string }>(
        tx,
        `SELECT u.email FROM users u JOIN memberships m ON m.user_id = u.id AND m.organization_id = $1 AND m.deactivated_at IS NULL WHERE u.id = ANY($2::uuid[]) AND u.is_active`,
        [organizationId, userIds],
      )
    ).map((r) => r.email),
  );
}

/** Peça enviada para aprovação: avisa quem aprova e tem acesso ao cliente (menos quem pediu). */
export async function notifyApprovalRequested(o: {
  organizationId: string;
  clientId: string;
  contentId: string;
  title: string;
  clientName: string;
  requestedBy: string;
  requestedByName: string;
  versionNumber: number;
  note: string;
}): Promise<void> {
  await safe(async () => {
    const rows = await withTx(systemCtx("notify.approvers"), (tx) =>
      many<{ email: string }>(
        tx,
        `SELECT u.email FROM memberships m JOIN users u ON u.id = m.user_id AND u.is_active
         WHERE m.organization_id = $1 AND m.deactivated_at IS NULL AND u.id <> $3
           AND (m.role IN ('owner', 'admin') OR (m.role = 'reviewer' AND EXISTS (SELECT 1 FROM client_access ca WHERE ca.client_id = $2 AND ca.user_id = u.id)))`,
        [o.organizationId, o.clientId, o.requestedBy],
      ),
    );
    await notifyUsers(o.organizationId, await approversOf(o.organizationId, o.clientId, o.requestedBy), {
      kind: "approval.requested",
      title: `Para aprovar: ${o.title}`,
      body: `${o.clientName} · versão ${o.versionNumber}, enviada por ${o.requestedByName}`,
      href: `/conteudos/${o.contentId}`,
    });
    await queueEmail(o.organizationId, {
      to: rows.map((r) => r.email),
      subject: `Para aprovar: ${o.title} (${o.clientName})`,
      text: [
        `${o.requestedByName} enviou a versão ${o.versionNumber} de "${o.title}" (${o.clientName}) para aprovação.`,
        o.note ? `\nObservação: ${o.note}` : "",
        `\nAbrir a peça: ${link(`/conteudos/${o.contentId}`)}`,
      ].join("\n"),
    });
  });
}

export async function notifyApprovalDecided(
  organizationId: string,
  o: {
    requestedBy: string | null;
    contentId: string;
    title: string;
    clientName: string;
    decision: "approved" | "rejected";
    by: string;
    note: string;
  },
): Promise<void> {
  await safe(async () => {
    if (!o.requestedBy) return;
    await notifyUsers(organizationId, [o.requestedBy], {
      kind: o.decision === "approved" ? "approval.approved" : "approval.rejected",
      title: `${o.decision === "approved" ? "Aprovada" : "Pedido de ajuste"}: ${o.title}`,
      body: `${o.by}${o.note ? `: “${o.note.slice(0, 200)}”` : ""}`,
      href: `/conteudos/${o.contentId}`,
    });
    await queueEmail(organizationId, {
      to: await emailsOf(organizationId, [o.requestedBy]),
      subject: `${o.decision === "approved" ? "Aprovada" : "Pedido de ajuste"}: ${o.title} (${o.clientName})`,
      text: [
        `${o.by} ${o.decision === "approved" ? "aprovou" : "pediu ajustes em"} "${o.title}" (${o.clientName}).`,
        o.note ? `\nComentário: ${o.note}` : "",
        `\nAbrir a peça: ${link(`/conteudos/${o.contentId}`)}`,
      ].join("\n"),
    });
  });
}

export async function notifyPublicationFailed(
  organizationId: string,
  o: { requestedBy: string | null; network: string; account: string; title: string; error: string },
): Promise<void> {
  await safe(async () => {
    if (!o.requestedBy) return;
    await notifyUsers(organizationId, [o.requestedBy], {
      kind: "publication.failed",
      title: `Publicação não saiu: ${o.title}`,
      body: `${o.network} · ${o.error.slice(0, 300)}`,
      href: "/publicacoes?status=failed",
    });
    await queueEmail(organizationId, {
      to: await emailsOf(organizationId, [o.requestedBy]),
      subject: `Publicação não saiu: ${o.title} (${o.network})`,
      text: `A publicação de "${o.title}" em ${o.network} (${o.account}) falhou.\n\nMotivo: ${o.error}\n\nVer publicações: ${link("/publicacoes")}`,
    });
  });
}

/** Pedido de mudança em campanha: avisa a administração (menos quem pediu). */
export async function notifyAdActionRequested(o: {
  organizationId: string;
  requestedBy: string;
  requestedByName: string;
  clientName: string;
  name: string;
  summary: string;
  reason: string;
}): Promise<void> {
  await safe(async () => {
    const admins = await withTx(systemCtx("notify.ad_approvers"), (tx) =>
      many<{ user_id: string }>(
        tx,
        "SELECT user_id FROM memberships WHERE organization_id = $1 AND deactivated_at IS NULL AND role IN ('owner', 'admin') AND user_id <> $2",
        [o.organizationId, o.requestedBy],
      ),
    );
    const ids = admins.map((a) => a.user_id);
    const title = `Para aprovar na Meta: ${o.name}`;
    const body = `${o.clientName}. ${o.summary}. Pedido por ${o.requestedByName}.`;
    await notifyUsers(o.organizationId, ids, { kind: "ads.change_requested", title, body, href: "/campanhas" });
    await queueEmail(o.organizationId, {
      to: await emailsOf(o.organizationId, ids),
      subject: title,
      text: [body, o.reason ? `Motivo: ${o.reason}` : "", `Decidir: ${link("/campanhas")}`]
        .filter(Boolean)
        .join("\n\n"),
    });
  });
}

export async function notifyAdActionDecided(o: {
  organizationId: string;
  requestedBy: string;
  campaignId: string;
  name: string;
  summary: string;
  result: string;
}): Promise<void> {
  await safe(() =>
    notifyUsers(o.organizationId, [o.requestedBy], {
      kind: "ads.change_decided",
      title: `${o.summary}: ${o.name}`,
      body: o.result,
      href: `/campanhas/${o.campaignId}`,
    }),
  );
}

/** Resposta do cliente a uma proposta: avisa a administração. */
export async function notifyProposalDecided(o: {
  organizationId: string;
  proposalId: string;
  clientName: string;
  accepted: boolean;
  by: string;
  note: string;
}): Promise<void> {
  await safe(async () => {
    const admins = await withTx(systemCtx("notify.admins"), (tx) =>
      many<{ user_id: string }>(
        tx,
        "SELECT user_id FROM memberships WHERE organization_id = $1 AND deactivated_at IS NULL AND role IN ('owner', 'admin')",
        [o.organizationId],
      ),
    );
    const ids = admins.map((a) => a.user_id);
    const title = `Proposta ${o.accepted ? "aceita" : "recusada"}: ${o.clientName}`;
    const body = o.accepted
      ? `Aceita por ${o.by}. Falta criar o contrato no Financeiro.`
      : `Recusada por ${o.by}.${o.note ? ` Motivo: ${o.note}` : ""}`;
    const href = `/financeiro/propostas/${o.proposalId}`;
    await notifyUsers(o.organizationId, ids, { kind: "proposal.decided", title, body, href });
    await queueEmail(o.organizationId, {
      to: await emailsOf(o.organizationId, ids),
      subject: title,
      text: `${body}\n\nVer a proposta: ${link(href)}`,
    });
  });
}

/** Quem cuida do cliente: administração e criação com acesso, menos `except`. */
async function keepersOf(organizationId: string, clientId: string, except?: string): Promise<string[]> {
  const rows = await withTx(systemCtx("notify.keepers"), (tx) =>
    many<{ user_id: string }>(
      tx,
      `SELECT m.user_id FROM memberships m WHERE m.organization_id = $1 AND m.deactivated_at IS NULL AND ($3::uuid IS NULL OR m.user_id <> $3)
         AND (m.role IN ('owner', 'admin') OR (m.role = 'editor' AND EXISTS (SELECT 1 FROM client_access ca WHERE ca.client_id = $2 AND ca.user_id = m.user_id)))`,
      [organizationId, clientId, except ?? null],
    ),
  );
  return rows.map((r) => r.user_id);
}

const clientName = (clientId: string) =>
  withTx(systemCtx("notify.client"), async (tx) => {
    const [c] = await many<{ name: string }>(tx, "SELECT name FROM clients WHERE id = $1", [clientId]);
    return c?.name ?? "";
  });

/** Lead que chegou pelo formulário: no sino, para alguém responder logo. */
export async function notifyNewLead(o: {
  organizationId: string;
  clientId: string;
  leadId: string;
  name: string;
}): Promise<void> {
  await safe(async () =>
    notifyUsers(o.organizationId, await keepersOf(o.organizationId, o.clientId), {
      kind: "lead.created",
      title: `Lead novo: ${o.name || "sem nome"}`,
      body: await clientName(o.clientId),
      href: `/leads/${o.leadId}`,
    }),
  );
}

export async function notifyLeadsAssigned(auth: AuthContext, ownerId: string | null, leadIds: string[]): Promise<void> {
  if (!ownerId || ownerId === auth.userId || !leadIds.length) return;
  await safe(() =>
    notifyUsers(auth.organizationId, [ownerId], {
      kind: "lead.assigned",
      title: leadIds.length === 1 ? "Um lead agora é seu" : `${leadIds.length} leads agora são seus`,
      body: `Passado por ${auth.userName}`,
      href: leadIds.length === 1 ? `/leads/${leadIds[0]}` : `/leads?responsavel=${ownerId}`,
    }),
  );
}

/** Nota baixa ou comentário no NPS: pede atenção; as demais ficam só na tela. */
export async function notifyNpsAnswer(o: {
  organizationId: string;
  clientId: string;
  score: number;
  comment: string;
}): Promise<void> {
  if (o.score > 6 && !o.comment) return;
  await safe(async () =>
    notifyUsers(o.organizationId, await keepersOf(o.organizationId, o.clientId), {
      kind: "nps.answer",
      title: `NPS de ${await clientName(o.clientId)}: nota ${o.score}`,
      body: o.comment ? `“${o.comment.slice(0, 300)}”` : "Sem comentário.",
      href: `/resultados/nps?cliente=${o.clientId}`,
    }),
  );
}

/** Comentário numa peça: avisa quem criou, o responsável e quem já comentou. */
export async function notifyComment(auth: AuthContext, contentId: string, body: string): Promise<void> {
  await safe(async () => {
    const rows = await withTx(systemCtx("notify.comment"), (tx) =>
      many<{ title: string; people: Array<string | null> }>(
        tx,
        `SELECT ci.title, ARRAY[ci.created_by, ci.assignee_id] || ARRAY(SELECT DISTINCT author_id FROM content_comments WHERE content_item_id = ci.id) AS people
         FROM content_items ci WHERE ci.id = $1`,
        [contentId],
      ),
    );
    if (!rows[0]) return;
    await notifyUsers(
      auth.organizationId,
      rows[0].people.filter((p) => p !== auth.userId),
      {
        kind: "content.commented",
        title: `Comentário em ${rows[0].title}`,
        body: `${auth.userName}: “${body.slice(0, 300)}”`,
        href: `/conteudos/${contentId}`,
      },
    );
  });
}
