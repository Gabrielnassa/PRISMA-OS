import { describe, expect, it } from "vitest";
import { many, systemCtx, userCtx, withTx } from "../../src/server/db";
import { login } from "../../src/server/auth/service";
import { createClient } from "../../src/server/services/clients";
import { listHistory, teamActivity } from "../../src/server/services/history";
import { setupTwoLogins } from "../../src/server/services/team-setup";
import { changeOwnEmail, listMembers, resetTemporaryPassword, updateMember } from "../../src/server/services/users";
import { PASSWORD, addMember, authFor, newOrg, uniqueEmail } from "./helpers";

async function twoLogins() {
  const { owner, email: oldEmail } = await newOrg();
  const extra = await addMember(owner, "editor");
  const principal = { name: "Conta Principal", email: uniqueEmail("adm"), password: "Principal#2027" };
  const partner = { name: "Sócio", email: uniqueEmail("socio"), password: "Parceria#2027" };
  const result = await setupTwoLogins({
    organizationId: owner.organizationId,
    principal,
    partner,
    principalFrom: owner.userId,
  });
  return {
    owner,
    oldEmail,
    extra,
    principal,
    partner,
    result,
    adm: await authFor(principal.email, principal.password),
    socio: await authFor(partner.email, partner.password),
  };
}

describe("dois logins", () => {
  it("troca o e-mail de quem já usava, cria o sócio e desativa os demais", async () => {
    const t = await twoLogins();
    expect(t.adm).toMatchObject({
      userId: t.owner.userId,
      role: "owner",
      isPrincipal: true,
      mustChangePassword: false,
    });
    expect(t.socio).toMatchObject({ role: "owner", isPrincipal: false, mustChangePassword: false });
    expect(t.result.deactivated).toEqual([t.extra.email]);
    await expect(login({ email: t.oldEmail, password: PASSWORD, ip: "10.9.9.1" })).rejects.toThrow();
    expect((await listMembers(t.adm)).filter((m) => m.isActive)).toHaveLength(2);
    // Rodar de novo não duplica nada.
    const again = await setupTwoLogins({
      organizationId: t.adm.organizationId,
      principal: t.principal,
      partner: t.partner,
    });
    expect(again).toEqual({ principalId: t.result.principalId, partnerId: t.result.partnerId, deactivated: [] });
  });

  it("os dois trabalham em tudo, mas só a conta principal vê a atividade", async () => {
    const { adm, socio } = await twoLogins();
    const { id: clientId } = await createClient(socio, { name: "Cliente do sócio", segment: "Moda" });
    const { items } = await listHistory(adm, { personId: socio.userId });
    expect(items.map((i) => i.action)).toEqual(expect.arrayContaining(["auth.login", "client.created"]));
    expect(items.every((i) => i.actorName === "Sócio")).toBe(true);
    const summary = await teamActivity(adm);
    expect(summary.find((p) => p.userId === socio.userId)).toMatchObject({ logins: 1, other: 1 });

    await expect(listHistory(socio)).rejects.toThrow(/conta principal/);
    await expect(teamActivity(socio)).rejects.toThrow(/conta principal/);
    // O banco também recusa: consultando direto, o sócio só encontra o que ele mesmo fez.
    await createClient(adm, { name: "Cliente da principal", segment: "Moda" });
    const seen = await withTx(userCtx(socio.userId), (tx) =>
      many<{ actor_user_id: string | null }>(tx, "SELECT actor_user_id FROM audit_logs"),
    );
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every((r) => r.actor_user_id === socio.userId)).toBe(true);
    expect((await listMembers(socio)).find((m) => m.userId === adm.userId)?.lastLoginAt).toBeNull();
    expect(clientId).toBeTruthy();
  });

  it("o sócio não altera, não rebaixa e não toma a conta principal", async () => {
    const { adm, socio } = await twoLogins();
    await expect(updateMember(socio, adm.userId, { role: "viewer", isActive: false, clientIds: [] })).rejects.toThrow(
      /conta principal/,
    );
    await expect(resetTemporaryPassword(socio, adm.userId)).rejects.toThrow(/conta principal/);
    await expect(
      withTx(userCtx(socio.userId), (tx) =>
        tx.query("UPDATE organizations SET principal_user_id = $2 WHERE id = $1", [socio.organizationId, socio.userId]),
      ),
    ).rejects.toThrow(/servidor/);
  });

  it("cada um troca o próprio login confirmando a senha, e a troca fica registrada", async () => {
    const { adm, socio, partner } = await twoLogins();
    const next = uniqueEmail("novo");
    await expect(changeOwnEmail(socio, { email: next, password: "errada-123456" })).rejects.toThrow(/senha/);
    await expect(changeOwnEmail(socio, { email: adm.email, password: partner.password })).rejects.toThrow(/outro/);
    await changeOwnEmail(socio, { email: next.toUpperCase(), password: partner.password });
    expect((await authFor(next, partner.password)).userId).toBe(socio.userId);
    await expect(login({ email: partner.email, password: partner.password, ip: "10.9.9.2" })).rejects.toThrow();
    const { items } = await listHistory(adm, { personId: socio.userId, group: "user" });
    expect(items[0]).toMatchObject({ action: "user.email_changed", metadata: { from: partner.email, to: next } });
  });

  it("não guarda a senha em texto", async () => {
    const { principal } = await twoLogins();
    const rows = await withTx(systemCtx("teste"), (tx) =>
      many<{ password_hash: string }>(tx, "SELECT password_hash FROM users WHERE email = $1", [principal.email]),
    );
    expect(rows[0]!.password_hash).toMatch(/^scrypt\$/);
    const logs = await withTx(systemCtx("teste"), (tx) =>
      many(tx, "SELECT 1 FROM audit_logs WHERE metadata::text LIKE $1", [`%${principal.password}%`]),
    );
    expect(logs).toHaveLength(0);
  });
});
