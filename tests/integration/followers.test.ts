import { afterEach, describe, expect, it } from "vitest";
import { one, systemCtx, withTx } from "../../src/server/db";
import { seal } from "../../src/server/crypto/secrets";
import { NotFoundError } from "../../src/server/errors";
import { setSocialFetch } from "../../src/server/integrations/social/http";
import type { AuthContext } from "../../src/server/auth/types";
import { createClient } from "../../src/server/services/clients";
import { recentFollowers, syncFollowers } from "../../src/server/services/followers";
import { createReportLink, monthlyReport, publicReport } from "../../src/server/services/reports";
import { disconnectAccount } from "../../src/server/services/social-accounts";
import { addMember, newOrg } from "./helpers";
import { fakeFetch } from "../support/fake-fetch";

const sys = (sql: string, args: unknown[]) => withTx(systemCtx("teste"), (tx) => tx.query(sql, args));
afterEach(async () => {
  setSocialFetch(undefined);
  await sys("UPDATE social_accounts SET status = 'reconnect' WHERE status = $1", ["active"]);
});

async function account(owner: AuthContext, clientId: string, network: "instagram" | "youtube") {
  await sys("UPDATE social_accounts SET followers_checked_at = 'infinity' WHERE client_id <> $1", [clientId]);
  return withTx(systemCtx("teste"), (tx) =>
    one<{ id: string }>(
      tx,
      `INSERT INTO social_accounts (organization_id, client_id, network, external_id, username, access_sealed)
       VALUES ($1, $2, $3, $4, 'padaria', $5) RETURNING id`,
      [
        owner.organizationId,
        clientId,
        network,
        `${network}-1`,
        seal("token", `acct:${owner.organizationId}:${clientId}:${network}`),
      ],
    ),
  );
}
const followersAre = (n: number) =>
  setSocialFetch(
    fakeFetch([
      { match: /fields=followers_count/, reply: () => ({ json: { followers_count: n } }) },
      {
        match: /youtube\/v3\/channels/,
        reply: () => ({
          json: { items: [{ id: "c", snippet: { title: "Canal" }, statistics: { hiddenSubscriberCount: true } }] },
        }),
      },
    ]).fn,
  );
const at = (day: string) => new Date(`${day}T15:00:00Z`);

describe("seguidores", () => {
  it("lê uma vez por dia e mostra o crescimento no relatório, também no link do cliente", async () => {
    const { owner } = await newOrg();
    const { id: clientId } = await createClient(owner, { name: "Padaria Sol" });
    const { id } = await account(owner, clientId, "instagram");
    followersAre(1000);
    expect(await syncFollowers(at("2027-01-01"))).toMatchObject({ accounts: 1, failed: 0 });
    expect(await syncFollowers(new Date(at("2027-01-01").getTime() + 3_600_000))).toMatchObject({ accounts: 0 });
    // Três dias não bastam para comparar.
    followersAre(1010);
    await syncFollowers(at("2027-01-04"));
    expect((await monthlyReport(owner, clientId, "2027-01")).followers).toMatchObject([
      { network: "instagram", label: "@padaria", followers: 1010, change: null },
    ]);
    followersAre(1120);
    await syncFollowers(at("2027-01-31"));
    followersAre(1100);
    await syncFollowers(at("2027-02-20"));
    expect((await monthlyReport(owner, clientId, "2027-01")).followers).toMatchObject([
      { followers: 1120, change: 120, since: "2027-01-01" },
    ]);
    // Fevereiro compara com a última leitura de janeiro.
    expect((await monthlyReport(owner, clientId, "2027-02")).followers).toMatchObject([
      { followers: 1100, change: -20, since: "2027-01-31" },
    ]);
    expect((await monthlyReport(owner, clientId, "2026-12")).followers).toEqual([]);

    const { url } = await createReportLink(owner, clientId, "2027-01");
    expect((await publicReport(url.split("/").pop()!))!.followers).toHaveLength(1);
    // Desconectar não apaga o que já foi lido.
    await disconnectAccount(owner, id);
    expect((await monthlyReport(owner, clientId, "2027-01")).followers).toHaveLength(1);
    const outsider = await newOrg();
    await expect(recentFollowers(outsider.owner, clientId)).rejects.toThrow(NotFoundError);
    await expect(recentFollowers(await addMember(owner, "editor"), clientId)).rejects.toThrow(NotFoundError);
  });

  it("canal com inscritos escondidos não inventa número e acesso vencido pede reconexão", async () => {
    const { owner } = await newOrg();
    const { id: clientId } = await createClient(owner, { name: "Oficina" });
    await account(owner, clientId, "youtube");
    followersAre(0);
    expect(await syncFollowers(at("2027-01-01"))).toMatchObject({ accounts: 1, failed: 0 });
    expect(await recentFollowers(owner, clientId, at("2027-01-01"))).toEqual([]);

    const { id } = await account(owner, clientId, "instagram");
    setSocialFetch(
      fakeFetch([{ match: /followers_count/, reply: () => ({ status: 400, json: { error: { code: 190 } } }) }]).fn,
    );
    expect(await syncFollowers(at("2027-01-01"))).toMatchObject({ failed: 1 });
    const row = await withTx(systemCtx("teste"), (tx) =>
      one<{ status: string }>(tx, "SELECT status FROM social_accounts WHERE id = $1", [id]),
    );
    expect(row.status).toBe("reconnect");
  });
});
