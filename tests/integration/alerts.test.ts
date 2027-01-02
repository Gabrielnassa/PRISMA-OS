import { afterEach, describe, expect, it } from "vitest";
import { many, systemCtx, withTx } from "../../src/server/db";
import type { AuthContext } from "../../src/server/auth/types";
import { checkAlerts } from "../../src/server/services/alerts";
import { createClient } from "../../src/server/services/clients";
import { saveSmtp } from "../../src/server/services/email";
import { listInbox } from "../../src/server/services/inbox";
import { addMember, giveAccess, newOrg } from "./helpers";

const sys = <T extends object>(sql: string, args: unknown[] = []) =>
  withTx(systemCtx("teste"), (tx) => many<T>(tx, sql, args));

// O banco é compartilhado: os avisos só valem para quem o teste cria.
const quiet = async () => {
  await sys("UPDATE memberships SET deactivated_at = now() WHERE deactivated_at IS NULL");
  await sys("DELETE FROM scheduled_tasks WHERE key = 'financeiro'");
};
afterEach(quiet);

const T0 = new Date("2027-01-05T12:00:00Z");
const at = (minutes: number) => new Date(T0.getTime() + minutes * 60_000);
const alerts = async (auth: AuthContext) =>
  (await listInbox(auth)).items.filter((i) => i.kind.startsWith("alert.")).map((i) => i.title);
const mails = (auth: AuthContext) =>
  sys<{ payload: { to: string[]; subject: string; text: string } }>(
    "SELECT payload FROM jobs WHERE organization_id = $1 AND type = 'email.send'",
    [auth.organizationId],
  );
const connect = (auth: AuthContext, clientId: string) =>
  sys(
    `INSERT INTO social_accounts (organization_id, client_id, network, external_id, access_sealed, status, last_error)
     VALUES ($1, $2, 'instagram', gen_random_uuid()::text, 'x', 'reconnect', 'O acesso expirou.')`,
    [auth.organizationId, clientId],
  );

async function setup() {
  await quiet();
  const { owner, email } = await newOrg();
  const { id: clientId } = await createClient(owner, { name: "Clínica Aurora" });
  await saveSmtp(owner, {
    host: "smtp.exemplo.com",
    port: 465,
    secure: true,
    user: "avisos@exemplo.com",
    from: "avisos@exemplo.com",
    password: "senha-ficticia",
  });
  return { owner, email, clientId };
}

describe("alertas", () => {
  it("avisa a conta desconectada uma vez, lembra depois de três dias e diz quando volta", async () => {
    const { owner, email, clientId } = await setup();
    const withAccess = await addMember(owner, "editor");
    await giveAccess(owner, withAccess, clientId);
    const without = await addMember(owner, "editor");
    await connect(owner, clientId);

    await checkAlerts(at(0));
    await checkAlerts(at(15));
    const title = "Instagram de Clínica Aurora desconectou";
    expect((await alerts(owner)).filter((t) => t === title)).toHaveLength(1);
    expect(await alerts(withAccess)).toEqual([title]);
    expect(await alerts(without)).toEqual([]);
    const sent = (await mails(owner)).filter((m) => m.payload.text.includes(title));
    expect(sent.flatMap((m) => m.payload.to).sort()).toEqual([email, withAccess.email].sort());
    expect(sent[0]!.payload.text).toContain(`/clientes/${clientId}?aba=redes`);

    await checkAlerts(at(3 * 24 * 60 + 1));
    expect(await alerts(withAccess)).toEqual([title, title]);

    await sys("UPDATE social_accounts SET status = 'active', last_error = NULL WHERE client_id = $1", [clientId]);
    await checkAlerts(at(3 * 24 * 60 + 16));
    await checkAlerts(at(3 * 24 * 60 + 31));
    expect((await alerts(withAccess)).filter((t) => t.startsWith("Resolvido"))).toEqual([`Resolvido: ${title}`]);
  });

  it("tarefa do sistema com falha só avisa se continuar, e só a administração", async () => {
    const { owner } = await setup();
    const editor = await addMember(owner, "editor");
    const fail = () =>
      sys("INSERT INTO scheduled_tasks (key, next_run_at, last_error) VALUES ('financeiro', 'infinity', 'Erro X')");
    const title = "Mensalidades e vencimentos não está rodando";
    await fail();
    await checkAlerts(at(0));
    expect(await alerts(owner)).not.toContain(title);
    // Passou sozinha antes da segunda conferência: nenhum aviso, nem de volta.
    await sys("DELETE FROM scheduled_tasks WHERE key = 'financeiro'");
    await checkAlerts(at(15));
    expect((await alerts(owner)).join()).not.toContain("Mensalidades");

    await fail();
    await checkAlerts(at(30));
    await checkAlerts(at(45));
    expect(await alerts(owner)).toContain(title);
    expect(await alerts(editor)).toEqual([]);
  });

  it("e-mail que não sai avisa só no sino", async () => {
    const { owner } = await setup();
    await sys(
      `INSERT INTO jobs (organization_id, type, status, last_error, finished_at, idempotency_key)
       VALUES ($1, 'email.send', 'failed', 'O servidor de e-mail recusou o usuário ou a senha.', now(), gen_random_uuid()::text)`,
      [owner.organizationId],
    );
    await checkAlerts(at(0));
    expect(await alerts(owner)).toContain("Os e-mails não estão saindo");
    expect((await mails(owner)).filter((m) => m.payload.subject)).toEqual([]);
  });

  it("não avisa de cliente arquivado nem de outra agência", async () => {
    const { owner, clientId } = await setup();
    const other = await newOrg();
    await connect(owner, clientId);
    await sys("UPDATE clients SET status = 'archived' WHERE id = $1", [clientId]);
    await checkAlerts(at(0));
    expect((await alerts(owner)).join()).not.toContain("Aurora");
    await sys("UPDATE clients SET status = 'active' WHERE id = $1", [clientId]);
    await checkAlerts(at(15));
    expect(await alerts(owner)).toContain("Instagram de Clínica Aurora desconectou");
    expect((await alerts(other.owner)).join()).not.toContain("Aurora");
  });
});
