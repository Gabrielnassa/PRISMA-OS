import { slugify } from "@/lib/slug";
import { z } from "zod";
import { many, maybeOne, one, systemCtx, userCtx, withTx, type Queryable } from "../db";
import type { AuthContext } from "../auth/types";
import { assertCan } from "../authz/permissions";
import { ConflictError, NotFoundError, ValidationError } from "../errors";
import { randomToken, sha256 } from "../crypto/secrets";
import { addDays, dateInTimeZone } from "@/lib/ads/dates";
import {
  contractEnd,
  DEFAULT_TERMS,
  monthlyTotal,
  onceTotal,
  validDocument,
  type ProposalContent,
  type ProposalStatus,
} from "@/lib/proposal";
import { AGENCY_TIME_ZONE } from "@/lib/schedule-time";
import { audit, userActor } from "./audit";
import { createClient, requireClient } from "./clients";
import { addCharge, isoDate, money, saveContract } from "./finance";
import { parseInput } from "../validate";
import { publicBase } from "./integration-apps";
import { notifyProposalDecided } from "./notifications";
import { hitRateLimit } from "./rate-limit";

/**
 * Propostas com contrato. Rascunho pode mudar; depois de gerado o link o texto
 * fica travado, e o aceite guarda quem aceitou, quando e a impressão digital do
 * que foi lido. O contrato do Financeiro só nasce quando alguém da agência confirma.
 */

const today = (now: Date) => dateInTimeZone(now, AGENCY_TIME_ZONE);
const text = (max: number) =>
  z
    .string()
    .trim()
    .max(max, `Use até ${max.toLocaleString("pt-BR")} caracteres.`);

const ItemSchema = z.object({
  description: text(300).min(1, "Descreva o item."),
  amount: money("Informe o valor de cada item."),
  monthly: z.boolean(),
});

const ProposalSchema = z.object({
  clientId: z.union([z.literal("").transform(() => null), z.string().uuid(), z.null()]).default(null),
  clientName: text(160).min(2, "Informe para quem é a proposta."),
  validUntil: isoDate("Informe até quando a proposta vale."),
  intro: text(3000).default(""),
  items: z.array(ItemSchema).min(1, "Inclua pelo menos um item.").max(30, "Use até 30 itens."),
  dueDay: z.coerce
    .number("Use um dia de 1 a 31.")
    .int()
    .min(1, "Use um dia de 1 a 31.")
    .max(31, "Use um dia de 1 a 31."),
  startsOn: isoDate("Informe o começo do contrato."),
  months: z
    .union([
      z.literal("").transform(() => null),
      z.null(),
      z.coerce.number("Use de 1 a 60 meses.").int().min(1, "Use de 1 a 60 meses.").max(60, "Use de 1 a 60 meses."),
    ])
    .default(null),
  agency: text(1000).default(""),
  client: text(1000).default(""),
  terms: text(30_000).default(""),
});
export type ProposalInput = z.input<typeof ProposalSchema>;

export interface Proposal {
  id: string;
  clientId: string | null;
  clientName: string;
  status: ProposalStatus;
  validUntil: string;
  content: ProposalContent;
  sentAt: string | null;
  openedAt: string | null;
  decidedAt: string | null;
  decidedName: string | null;
  decidedDocument: string | null;
  declineNote: string | null;
  contentHash: string | null;
  contractedAt: string | null;
  createdAt: string;
}

type Row = {
  id: string;
  organization_id: string;
  client_id: string | null;
  client_name: string;
  status: ProposalStatus;
  valid_until: string;
  content: ProposalContent;
  sent_at: Date | null;
  opened_at: Date | null;
  decided_at: Date | null;
  decided_name: string | null;
  decided_document: string | null;
  decline_note: string | null;
  content_hash: string | null;
  contracted_at: Date | null;
  created_at: Date;
};

const SELECT = `SELECT id, organization_id, client_id, client_name, status, valid_until::text AS valid_until, content, sent_at, opened_at,
  decided_at, decided_name, decided_document, decline_note, content_hash, contracted_at, created_at FROM proposals`;

const map = (r: Row): Proposal => ({
  id: r.id,
  clientId: r.client_id,
  clientName: r.client_name,
  status: r.status,
  validUntil: r.valid_until,
  content: r.content,
  sentAt: r.sent_at?.toISOString() ?? null,
  openedAt: r.opened_at?.toISOString() ?? null,
  decidedAt: r.decided_at?.toISOString() ?? null,
  decidedName: r.decided_name,
  decidedDocument: r.decided_document,
  declineNote: r.decline_note,
  contentHash: r.content_hash,
  contractedAt: r.contracted_at?.toISOString() ?? null,
  createdAt: r.created_at.toISOString(),
});

async function requireProposal(tx: Queryable, auth: AuthContext, id: string, lock = false): Promise<Row> {
  const r = z.string().uuid().safeParse(id).success
    ? await maybeOne<Row>(tx, `${SELECT} WHERE id = $1 AND organization_id = $2 ${lock ? "FOR UPDATE" : ""}`, [
        id,
        auth.organizationId,
      ])
    : null;
  if (!r) throw new NotFoundError("Proposta não encontrada.");
  return r;
}

export async function listProposals(auth: AuthContext): Promise<Proposal[]> {
  assertCan(auth.role, "finance.view");
  const rows = await withTx(userCtx(auth.userId), (tx) =>
    many<Row>(tx, `${SELECT} WHERE organization_id = $1 ORDER BY created_at DESC LIMIT 200`, [auth.organizationId]),
  );
  return rows.map(map);
}

export async function getProposal(auth: AuthContext, id: string): Promise<Proposal> {
  assertCan(auth.role, "finance.view");
  return withTx(userCtx(auth.userId), async (tx) => map(await requireProposal(tx, auth, id)));
}

/** Proposta nova: os dados da agência e as cláusulas vêm da última, quando há uma. */
export async function blankProposal(
  auth: AuthContext,
  now = new Date(),
): Promise<{ validUntil: string; content: ProposalContent }> {
  assertCan(auth.role, "finance.manage");
  const last = await withTx(userCtx(auth.userId), (tx) =>
    maybeOne<{ content: ProposalContent }>(
      tx,
      "SELECT content FROM proposals WHERE organization_id = $1 ORDER BY created_at DESC LIMIT 1",
      [auth.organizationId],
    ),
  );
  const day = today(now);
  return {
    validUntil: addDays(day, 15),
    content: {
      intro: "",
      items: [],
      dueDay: last?.content.dueDay ?? 10,
      startsOn: addDays(day, 15),
      months: last?.content.months ?? 12,
      agency: last?.content.agency || auth.organizationName,
      client: "",
      terms: last?.content.terms || DEFAULT_TERMS,
    },
  };
}

/** Cria ou altera um rascunho. */
export async function saveProposal(auth: AuthContext, id: string | null, raw: ProposalInput): Promise<{ id: string }> {
  assertCan(auth.role, "finance.manage");
  const { clientId, clientName, validUntil, ...content } = parseInput(ProposalSchema, raw);
  return withTx(userCtx(auth.userId), async (tx) => {
    if (clientId) await requireClient(tx, auth, clientId);
    if (id) {
      const old = await requireProposal(tx, auth, id, true);
      if (old.status !== "draft")
        throw new ConflictError("Esta proposta já foi enviada. Volte para rascunho antes de mudar o texto.");
    }
    const row = id
      ? await one<{ id: string }>(
          tx,
          "UPDATE proposals SET client_id = $2, client_name = $3, valid_until = $4, content = $5 WHERE id = $1 RETURNING id",
          [id, clientId, clientName, validUntil, JSON.stringify(content)],
        )
      : await one<{ id: string }>(
          tx,
          `INSERT INTO proposals (organization_id, client_id, client_name, valid_until, content, created_by)
           VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
          [auth.organizationId, clientId, clientName, validUntil, JSON.stringify(content), auth.userId],
        );
    await audit(tx, userActor(auth), {
      organizationId: auth.organizationId,
      clientId,
      action: id ? "proposal.updated" : "proposal.created",
      entityType: "proposal",
      entityId: row.id,
      metadata: { name: clientName, monthly: monthlyTotal(content.items), once: onceTotal(content.items) },
    });
    return row;
  });
}

/** Gera o link do cliente e trava o texto. Gerar de novo troca o link; o anterior para de abrir. */
export async function sendProposal(auth: AuthContext, id: string, now = new Date()): Promise<{ url: string }> {
  assertCan(auth.role, "finance.manage");
  const base = publicBase().url;
  if (!base) throw new ValidationError("Defina APP_URL (o endereço do sistema) para gerar links.");
  const token = randomToken(24);
  await withTx(userCtx(auth.userId), async (tx) => {
    const p = await requireProposal(tx, auth, id, true);
    if (p.status !== "draft" && p.status !== "sent") throw new ConflictError("O cliente já respondeu esta proposta.");
    if (p.valid_until < today(now))
      throw new ValidationError("A validade já passou. Volte para rascunho e escolha outra data.");
    await tx.query("UPDATE proposals SET status = 'sent', token_hash = $2, sent_at = $3 WHERE id = $1", [
      id,
      sha256(token),
      now.toISOString(),
    ]);
    await audit(tx, userActor(auth), {
      organizationId: auth.organizationId,
      clientId: p.client_id,
      action: "proposal.sent",
      entityType: "proposal",
      entityId: id,
      metadata: { name: p.client_name },
    });
  });
  return { url: `${base}/proposta/${token}` };
}

/** Volta para rascunho: o link para de abrir e o texto pode mudar. Uma aceita não volta. */
export async function reopenProposal(auth: AuthContext, id: string): Promise<void> {
  assertCan(auth.role, "finance.manage");
  await withTx(userCtx(auth.userId), async (tx) => {
    const p = await requireProposal(tx, auth, id, true);
    if (p.status === "accepted")
      throw new ConflictError("A proposta já foi aceita. Crie outra para mudar o combinado.");
    await tx.query(
      `UPDATE proposals SET status = 'draft', token_hash = NULL, sent_at = NULL, opened_at = NULL, decided_at = NULL,
         decided_name = NULL, decided_document = NULL, decided_ip = NULL, decline_note = NULL WHERE id = $1`,
      [id],
    );
    await audit(tx, userActor(auth), {
      organizationId: auth.organizationId,
      clientId: p.client_id,
      action: "proposal.reopened",
      entityType: "proposal",
      entityId: id,
      metadata: { name: p.client_name },
    });
  });
}

export async function deleteProposal(auth: AuthContext, id: string): Promise<void> {
  assertCan(auth.role, "finance.manage");
  await withTx(userCtx(auth.userId), async (tx) => {
    const p = await requireProposal(tx, auth, id, true);
    if (p.status === "accepted")
      throw new ConflictError("Uma proposta aceita não pode ser excluída: ela é o contrato.");
    await tx.query("DELETE FROM proposals WHERE id = $1", [id]);
    await audit(tx, userActor(auth), {
      organizationId: auth.organizationId,
      clientId: p.client_id,
      action: "proposal.deleted",
      entityType: "proposal",
      entityId: id,
      metadata: { name: p.client_name },
    });
  });
}

export type PublicProposal = Pick<
  Proposal,
  "clientName" | "status" | "validUntil" | "content" | "decidedAt" | "decidedName" | "contentHash"
> & { organizationName: string };

const TOKEN = /^[A-Za-z0-9_-]{20,64}$/;
/** O rascunho e o link trocado não abrem: o hash deixa de existir. */
const PUBLIC = `${SELECT.replace("FROM proposals", ", (SELECT o.name FROM organizations o WHERE o.id = organization_id) AS org_name FROM proposals")} WHERE token_hash = $1`;

/** Proposta pelo link do cliente; `null` se o link não vale. */
export async function publicProposal(token: string): Promise<PublicProposal | null> {
  if (!TOKEN.test(token)) return null;
  const r = await withTx(systemCtx("proposal.view"), async (tx) => {
    const row = await maybeOne<Row & { org_name: string }>(tx, PUBLIC, [sha256(token)]);
    if (row) await tx.query("UPDATE proposals SET opened_at = coalesce(opened_at, now()) WHERE id = $1", [row.id]);
    return row;
  });
  if (!r) return null;
  const p = map(r);
  return {
    organizationName: r.org_name,
    clientName: p.clientName,
    status: p.status,
    validUntil: p.validUntil,
    content: p.content,
    decidedAt: p.decidedAt,
    decidedName: p.decidedName,
    contentHash: p.contentHash,
  };
}

const DecisionSchema = z.discriminatedUnion("decision", [
  z.object({
    decision: z.literal("accept"),
    name: text(160).min(3, "Informe o seu nome completo."),
    document: z.string().trim().max(20, "CPF ou CNPJ inválido.").refine(validDocument, "CPF ou CNPJ inválido."),
    agree: z.literal(true, "Marque que leu e concorda."),
  }),
  z.object({
    decision: z.literal("decline"),
    name: text(160).min(3, "Informe o seu nome completo."),
    note: text(2000).default(""),
  }),
]);

/** O texto que identifica o que foi aceito, sempre na mesma ordem. */
const fingerprint = (r: Row) =>
  sha256(
    JSON.stringify([
      r.client_name,
      r.content.intro,
      r.content.items.map((i) => [i.description, i.amount, i.monthly]),
      r.content.dueDay,
      r.content.startsOn,
      r.content.months,
      r.content.agency,
      r.content.client,
      r.content.terms,
    ]),
  );

/** Resposta do cliente pelo link (sem login; o token é a autorização). */
export async function decideProposal(
  token: string,
  raw: { decision: string; name: string; document?: string; agree?: boolean; note?: string },
  o: { ip: string | null; now?: Date },
): Promise<void> {
  if (!TOKEN.test(token)) throw new NotFoundError("Proposta não encontrada.");
  await hitRateLimit(`proposal:${sha256(token).slice(0, 32)}`, 20, 3600);
  const d = parseInput(DecisionSchema, raw);
  const now = o.now ?? new Date();
  const r = await withTx(systemCtx("proposal.decide"), async (tx) => {
    const p = await maybeOne<Row>(tx, `${SELECT} WHERE token_hash = $1 FOR UPDATE`, [sha256(token)]);
    if (!p) throw new NotFoundError("Este link não vale mais. Peça um novo à agência.");
    if (p.status !== "sent") throw new ConflictError("Esta proposta já foi respondida.");
    if (p.valid_until < today(now)) throw new ConflictError("A proposta venceu. Peça uma nova à agência.");
    const accepted = d.decision === "accept";
    await tx.query(
      `UPDATE proposals SET status = $2, decided_at = $3, decided_name = $4, decided_document = $5, decided_ip = $6,
         decline_note = $7, content_hash = $8 WHERE id = $1`,
      [
        p.id,
        accepted ? "accepted" : "declined",
        now.toISOString(),
        d.name,
        accepted ? d.document : null,
        o.ip?.slice(0, 64) ?? null,
        accepted ? null : d.note,
        accepted ? fingerprint(p) : null,
      ],
    );
    await audit(
      tx,
      { type: "system" },
      {
        organizationId: p.organization_id,
        clientId: p.client_id,
        action: accepted ? "proposal.accepted" : "proposal.declined",
        entityType: "proposal",
        entityId: p.id,
        metadata: { name: p.client_name, by: d.name },
      },
    );
    return p;
  });
  await notifyProposalDecided({
    organizationId: r.organization_id,
    proposalId: r.id,
    clientName: r.client_name,
    accepted: d.decision === "accept",
    by: d.name,
    note: d.decision === "decline" ? d.note : "",
  });
}

/**
 * Proposta aceita vira contrato: usa o cliente da proposta ou o que já tem esse
 * nome, cadastra se não existir, grava a mensalidade e registra as cobranças
 * únicas com vencimento no começo. Tudo ou nada: uma falha no meio não deixa
 * cobrança para trás.
 */
export async function contractFromProposal(
  auth: AuthContext,
  id: string,
  now = new Date(),
): Promise<{ clientId: string }> {
  assertCan(auth.role, "finance.manage");
  return withTx(userCtx(auth.userId), async (tx) => {
    const p = await requireProposal(tx, auth, id, true);
    if (p.status !== "accepted") throw new ConflictError("O cliente ainda não aceitou esta proposta.");
    if (p.contracted_at) throw new ConflictError("O contrato desta proposta já foi criado.");
    let clientId = p.client_id;
    if (!clientId) {
      const name = p.client_name.slice(0, 120);
      const known = await maybeOne<{ id: string; status: string }>(
        tx,
        "SELECT id, status FROM clients WHERE organization_id = $1 AND slug = $2 FOR UPDATE",
        [auth.organizationId, slugify(name)],
      );
      if (known?.status === "archived")
        throw new ConflictError(`O cliente ${name} está arquivado. Reative o cadastro e tente de novo.`);
      // Sem ligação explícita com a proposta, não troca um contrato que já existe.
      // Consulta à parte, depois da trava: enxerga o contrato que outra proposta acabou de criar.
      if (known && (await maybeOne(tx, "SELECT 1 FROM client_contracts WHERE client_id = $1", [known.id])))
        throw new ConflictError(
          `${name} já tem contrato. Para renovar, mude o contrato e inclua as cobranças avulsas no Financeiro.`,
        );
      clientId = known?.id ?? (await createClient(auth, { name }, tx)).id;
    }
    await tx.query("UPDATE proposals SET contracted_at = $2, client_id = $3 WHERE id = $1", [
      id,
      now.toISOString(),
      clientId,
    ]);
    const { items, startsOn, months, dueDay } = p.content;
    const fee = monthlyTotal(items);
    if (fee > 0)
      await saveContract(
        auth,
        clientId,
        {
          monthlyFee: fee,
          dueDay,
          startsOn,
          endsOn: months ? contractEnd(startsOn, months) : "",
          notes: `Proposta aceita por ${p.decided_name} em ${dateInTimeZone(p.decided_at!, AGENCY_TIME_ZONE).split("-").reverse().join("/")}.`,
        },
        now,
        tx,
      );
    for (const i of items.filter((x) => !x.monthly))
      await addCharge(
        auth,
        { clientId, description: i.description.slice(0, 200), amount: i.amount, dueOn: startsOn },
        tx,
      );
    await audit(tx, userActor(auth), {
      organizationId: auth.organizationId,
      clientId,
      action: "proposal.contracted",
      entityType: "proposal",
      entityId: id,
      metadata: { name: p.client_name },
    });
    return { clientId };
  });
}
