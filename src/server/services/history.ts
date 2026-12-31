import { many, one, userCtx, withTx } from "../db";
import type { AuthContext } from "../auth/types";
import { ForbiddenError } from "../errors";

/** Atividade da agência: tudo o que foi feito, quem fez e quando. Só a conta principal vê. */
export interface HistoryEntry {
  id: number;
  action: string;
  actorName: string | null;
  actorType: string;
  clientName: string | null;
  entityType: string;
  entityId: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
}

const PAGE = 50;

function assertPrincipal(auth: AuthContext): void {
  if (!auth.isPrincipal) throw new ForbiddenError("Só a conta principal vê a atividade da equipe.");
}

export async function listHistory(
  auth: AuthContext,
  f: { clientId?: string; group?: string; personId?: string; page?: number } = {},
): Promise<{ items: HistoryEntry[]; total: number; pageSize: number }> {
  assertPrincipal(auth);
  const page = Math.max(1, Math.floor(f.page ?? 1));
  const group = f.group && /^[a-z_]{2,30}$/.test(f.group) ? `${f.group}.%` : null;
  return withTx(userCtx(auth.userId), async (tx) => {
    const where = `l.organization_id = $1 AND ($2::uuid IS NULL OR l.client_id = $2) AND ($3::text IS NULL OR l.action LIKE $3)
      AND ($4::uuid IS NULL OR l.actor_user_id = $4)`;
    const params = [auth.organizationId, f.clientId ?? null, group, f.personId ?? null];
    const total = await one<{ n: number }>(tx, `SELECT count(*)::int AS n FROM audit_logs l WHERE ${where}`, params);
    const rows = await many<{
      id: string;
      action: string;
      actor_name: string | null;
      actor_type: string;
      client_name: string | null;
      entity_type: string;
      entity_id: string | null;
      metadata: Record<string, unknown>;
      created_at: Date;
    }>(
      tx,
      `SELECT l.id::text, l.action, u.name AS actor_name, l.actor_type, c.name AS client_name, l.entity_type, l.entity_id, l.metadata, l.created_at
       FROM audit_logs l LEFT JOIN users u ON u.id = l.actor_user_id LEFT JOIN clients c ON c.id = l.client_id
       WHERE ${where} ORDER BY l.created_at DESC, l.id DESC LIMIT ${PAGE} OFFSET $5`,
      [...params, (page - 1) * PAGE],
    );
    return {
      items: rows.map((r) => ({
        id: Number(r.id),
        action: r.action,
        actorName: r.actor_name,
        actorType: r.actor_type,
        clientName: r.client_name,
        entityType: r.entity_type,
        entityId: r.entity_id,
        metadata: r.metadata,
        createdAt: r.created_at.toISOString(),
      })),
      total: total.n,
      pageSize: PAGE,
    };
  });
}

export interface PersonActivity {
  userId: string;
  name: string;
  logins: number;
  content: number;
  approvals: number;
  publications: number;
  other: number;
  lastAt: string | null;
}

/** Resumo por pessoa nos últimos dias, inclusive quem não fez nada. */
export async function teamActivity(auth: AuthContext, days = 7): Promise<PersonActivity[]> {
  assertPrincipal(auth);
  return withTx(userCtx(auth.userId), async (tx) => {
    const rows = await many<Omit<PersonActivity, "userId" | "lastAt"> & { user_id: string; last_at: Date | null }>(
      tx,
      `SELECT u.id AS user_id, u.name,
              count(l.id) FILTER (WHERE l.action = 'auth.login')::int AS logins,
              count(l.id) FILTER (WHERE l.action LIKE 'content.%' OR l.action LIKE 'editorial.%')::int AS content,
              count(l.id) FILTER (WHERE l.action LIKE 'approval.%')::int AS approvals,
              count(l.id) FILTER (WHERE l.action LIKE 'publication.%')::int AS publications,
              count(l.id) FILTER (WHERE l.action !~ '^(content|editorial|approval|publication)[.]' AND l.action <> 'auth.login')::int AS other,
              (SELECT max(x.created_at) FROM audit_logs x WHERE x.organization_id = m.organization_id AND x.actor_user_id = u.id) AS last_at
       FROM memberships m JOIN users u ON u.id = m.user_id
       LEFT JOIN audit_logs l ON l.organization_id = m.organization_id AND l.actor_user_id = u.id
         AND l.created_at > now() - make_interval(days => $2)
       WHERE m.organization_id = $1 AND m.deactivated_at IS NULL
       GROUP BY u.id, u.name, m.organization_id ORDER BY u.name`,
      [auth.organizationId, days],
    );
    return rows.map(({ user_id, last_at, ...r }) => ({
      ...r,
      userId: user_id,
      lastAt: last_at?.toISOString() ?? null,
    }));
  });
}
