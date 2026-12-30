import { afterEach, describe, expect, it } from "vitest";
import { many, systemCtx, withTx } from "../../src/server/db";
import type { AuthContext } from "../../src/server/auth/types";
import { createClient } from "../../src/server/services/clients";
import { sendDigests } from "../../src/server/services/digest";
import { saveSmtp } from "../../src/server/services/email";
import { listInbox, menuCounts } from "../../src/server/services/inbox";
import { updateMember } from "../../src/server/services/users";
import { addMember, newOrg } from "./helpers";

const sys = <T extends object>(sql: string, args: unknown[] = []) =>
  withTx(systemCtx("teste"), (tx) => many<T>(tx, sql, args));

// O banco é compartilhado: os resumos só valem para quem o teste cria.
afterEach(() => sys("UPDATE memberships SET deactivated_at = now() WHERE deactivated_at IS NULL"));

const MONDAY = new Date("2027-01-04T10:30:00Z"); // 7h30 em São Paulo
const TUESDAY = new Date("2027-01-05T10:30:00Z");
const SUNDAY = new Date("2027-01-03T10:30:00Z");

const digests = async (auth: AuthContext) => (await listInbox(auth)).items.filter((i) => i.kind.startsWith("digest."));

const failedPiece = (auth: AuthContext, clientId: string, title: string) =>
  sys(
    `INSERT INTO content_items (organization_id, client_id, title, channel, format, objective, briefing, status, created_by, request_id)
     VALUES ($1, $2, $3, 'instagram', 'post', 'engagement', '{}', 'failed', $4, gen_random_uuid())`,
    [auth.organizationId, clientId, title, auth.userId],
  );

describe("resumo automático", () => {
  it("segunda traz a semana no sino e por e-mail; nos outros dias, só o que é novo; fim de semana, nada", async () => {
    await sys("UPDATE memberships SET deactivated_at = now() WHERE deactivated_at IS NULL");
    const { owner, email } = await newOrg();
    const { id: a } = await createClient(owner, { name: "Clínica Aurora" });
    const { id: b } = await createClient(owner, { name: "Padaria Sol" });
    const editor = await addMember(owner, "editor");
    await updateMember(owner, editor.userId, { role: "editor", isActive: true, clientIds: [b] });
    await saveSmtp(owner, {
      host: "smtp.exemplo.com",
      port: 465,
      secure: true,
      user: "avisos@exemplo.com",
      from: "avisos@exemplo.com",
      password: "senha-ficticia",
    });
    await failedPiece(owner, a, "Peça que falhou");

    expect(await sendDigests(SUNDAY)).toEqual({ sent: 0 });
    await sendDigests(MONDAY);
    const [first] = await digests(owner);
    expect(first).toMatchObject({ kind: "digest.weekly", href: "/consultor" });
    expect(first!.body).toContain("Clínica Aurora");
    // Cada pessoa só recebe os clientes que acessa.
    expect(JSON.stringify(await digests(editor))).not.toContain("Aurora");
    const mails = await sys<{ payload: { to: string[]; text: string } }>(
      "SELECT payload FROM jobs WHERE organization_id = $1 AND type = 'email.send'",
      [owner.organizationId],
    );
    const mine = mails.find((m) => m.payload.to.includes(email))!;
    expect(mine.payload.text).toContain("Clínica Aurora");
    expect(
      mails
        .filter((m) => !m.payload.to.includes(email))
        .map((m) => m.payload.text)
        .join(),
    ).not.toContain("Aurora");

    // Nada mudou: terça fica em silêncio. Algo novo em outro cliente: avisa só dele.
    await sendDigests(TUESDAY);
    expect(await digests(owner)).toHaveLength(1);
    await failedPiece(owner, b, "Outra que falhou");
    await sendDigests(TUESDAY);
    const [daily] = await digests(owner);
    expect(daily).toMatchObject({ kind: "digest.daily" });
    expect(daily!.body).toContain("Padaria Sol");
    expect(daily!.body).not.toContain("Aurora");
  });

  it("os contadores do menu respeitam o acesso por cliente", async () => {
    const { owner } = await newOrg();
    const { id } = await createClient(owner, { name: "Clínica Aurora" });
    const editor = await addMember(owner, "editor");
    await sys(
      `WITH asset AS (
         INSERT INTO media_assets (organization_id, client_id, kind, filename, mime_type, size_bytes, sha256, storage_key)
         VALUES ($1, $2, 'video', 'v.mp4', 'video/mp4', 1, 'x', gen_random_uuid()::text) RETURNING id)
       INSERT INTO publications (organization_id, client_id, media_asset_id, network, kind, status, scheduled_at)
       SELECT $1, $2, id, 'instagram', 'video', 'failed', now() FROM asset`,
      [owner.organizationId, id],
    );
    expect(await menuCounts(owner)).toEqual({ approvals: 0, failedPublications: 1 });
    expect(await menuCounts(editor)).toEqual({ approvals: 0, failedPublications: 0 });
  });
});
