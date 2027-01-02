import type { Metadata } from "next";
import { requireAuth } from "@/server/auth/next";
import { listMembers } from "@/server/services/users";
import { listClients } from "@/server/services/clients";
import { can, ROLE_DESCRIPTIONS, ROLE_LABELS, ROLES } from "@/server/authz/permissions";
import { Badge, Card, CardHeader, EmptyState, PageHeader, formatDateTime } from "@/components/ui";
import { ClearTwoFactorForm, InviteForm, MemberForm, ResetPasswordForm } from "./forms";

export const metadata: Metadata = { title: "Equipe" };

export default async function UsersPage() {
  const auth = await requireAuth();
  if (!can(auth.role, "users.manage"))
    return <EmptyState title="Acesso restrito" description="Só proprietários e administradores gerenciam a equipe." />;
  const [members, clients] = await Promise.all([listMembers(auth), listClients(auth, { includeArchived: true })]);
  const roles = ROLES.filter((r) => r !== "owner" || auth.role === "owner").map((r) => ({
    id: r,
    label: ROLE_LABELS[r],
    description: ROLE_DESCRIPTIONS[r],
  }));
  return (
    <>
      <PageHeader title="Equipe" description="Acessos, papéis e clientes de cada pessoa" />
      <Card className="mb-6">
        <CardHeader title="Novo acesso" />
        <InviteForm
          roles={roles}
          clients={clients.filter((c) => c.status !== "archived").map((c) => ({ id: c.id, name: c.name }))}
        />
      </Card>
      <Card className="mb-6">
        <CardHeader title="Membros" description={members.length === 1 ? "1 pessoa" : `${members.length} pessoas`} />
        <ul className="divide-y divide-line">
          {members.map((m) => (
            <li key={m.userId} className="grid gap-3 px-5 py-4 md:grid-cols-[260px_1fr]">
              <div>
                <div className="font-medium text-fg">
                  {m.name} {m.userId === auth.userId ? <Badge tone="accent">você</Badge> : null}
                </div>
                <div className="text-sm text-muted">{m.email}</div>
                <div className="mt-1 flex flex-wrap gap-1">
                  <Badge>{ROLE_LABELS[m.role]}</Badge>
                  {m.isPrincipal ? <Badge>Conta principal</Badge> : null}
                  <Badge tone={m.twoFactor ? "success" : "neutral"}>{m.twoFactor ? "Duas etapas" : "Só senha"}</Badge>
                  {!m.isActive ? <Badge tone="danger">Inativo</Badge> : null}
                </div>
                {auth.isPrincipal || m.userId === auth.userId ? (
                  <div className="mt-1 text-xs text-muted">Último acesso: {formatDateTime(m.lastLoginAt)}</div>
                ) : null}
                {m.userId !== auth.userId && !m.isPrincipal && (m.role !== "owner" || auth.role === "owner") ? (
                  <>
                    <ResetPasswordForm userId={m.userId} email={m.email} />
                    {m.twoFactor ? <ClearTwoFactorForm userId={m.userId} email={m.email} /> : null}
                  </>
                ) : null}
              </div>
              {m.isPrincipal && m.userId !== auth.userId ? (
                <p className="text-sm text-muted">Só a própria pessoa altera a conta principal.</p>
              ) : m.role === "owner" && auth.role !== "owner" ? (
                <p className="text-sm text-muted">Somente proprietários alteram proprietários.</p>
              ) : (
                <MemberForm
                  member={m}
                  roles={roles}
                  clients={clients.map((c) => ({ id: c.id, name: c.name }))}
                  isSelf={m.userId === auth.userId}
                />
              )}
            </li>
          ))}
        </ul>
      </Card>
      <Card>
        <CardHeader title="Papéis" />
        <ul className="divide-y divide-line">
          {ROLES.map((r) => (
            <li key={r} className="px-5 py-3 text-base">
              <div className="font-medium text-fg">{ROLE_LABELS[r]}</div>
              <div className="text-muted">{ROLE_DESCRIPTIONS[r]}</div>
            </li>
          ))}
        </ul>
      </Card>
    </>
  );
}
