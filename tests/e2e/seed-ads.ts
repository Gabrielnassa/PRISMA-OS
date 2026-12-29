/**
 * Grava uma conta de anúncios de demonstração num cliente já criado pelo teste
 * (a Meta não é chamada). Uso: seed-ads.ts "<nome do cliente>" "<conta de scripts/seed-demo-ads.ts>".
 */
import { DEMO_ACCOUNTS, seedDemoAccount } from "../../scripts/seed-demo-ads";
import { closePool } from "../../src/server/db/pool";
import { one, systemCtx, withTx } from "../../src/server/db";

const [clientName, accountKey] = process.argv.slice(2);
const account = DEMO_ACCOUNTS[accountKey ?? ""];
if (!clientName || !account) throw new Error("Informe o nome do cliente e a conta de demonstração.");
const client = await withTx(systemCtx("e2e.seed_ads"), (tx) =>
  one<{ id: string; organization_id: string }>(tx, "SELECT id, organization_id FROM clients WHERE name = $1", [
    clientName,
  ]),
);
await seedDemoAccount({ organizationId: client.organization_id, clientId: client.id, account });
await closePool();
