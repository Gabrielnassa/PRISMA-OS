import { closePool } from "../../src/server/db/pool";
import { one, systemCtx, withTx } from "../../src/server/db";
import { seedDemoSeo } from "../../scripts/seed-demo-seo";

/** Liga ao cliente o site fictício da demonstração. Uso: seed-seo.ts "Nome do cliente". */
const name = process.argv[2]!;
const client = await withTx(systemCtx("e2e"), (tx) =>
  one<{ id: string; organization_id: string }>(tx, "SELECT id, organization_id FROM clients WHERE name = $1", [name]),
);
await seedDemoSeo({ organizationId: client.organization_id, clientId: client.id });
await closePool();
