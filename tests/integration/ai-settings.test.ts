import fs from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { many, one, systemCtx, userCtx, withTx } from "../../src/server/db";
import { ForbiddenError, ProviderNotConfiguredError, ValidationError } from "../../src/server/errors";
import { listConnectedAis, getProvider, providerStatus } from "../../src/server/ai/gateway";
import {
  listAiKeys,
  listAiRoutes,
  removeAiKey,
  saveAiKey,
  saveAiRoute,
  testAiKey,
} from "../../src/server/services/ai-settings";
import { healthChecks } from "../../src/server/services/health";
import { currentPrice } from "../../src/server/services/costs";
import { resetEnvCache } from "../../src/server/env";
import { KEYS, restoreAi, simulateAiNetwork } from "./ai-network";
import { addMember, newOrg } from "./helpers";

afterEach(restoreAi);

describe("chaves das IAs", () => {
  it("fica criptografada, nunca volta inteira e conecta a IA", async () => {
    simulateAiNetwork();
    const { owner } = await newOrg();
    expect(await providerStatus(owner.organizationId)).toMatchObject({ configured: false, connected: 0 });
    await saveAiKey(owner, "gemini", { key: `  ${KEYS.gemini}  ` });
    const row = await withTx(systemCtx("teste"), (tx) =>
      one<{ all: string; key_sealed: string }>(
        tx,
        "SELECT row_to_json(k)::text AS all, key_sealed FROM ai_keys k WHERE organization_id = $1",
        [owner.organizationId],
      ),
    );
    expect(row.key_sealed).toMatch(/^v1:/);
    expect(row.all).not.toContain(KEYS.gemini);

    const keys = await listAiKeys(owner);
    expect(JSON.stringify(keys)).not.toContain(KEYS.gemini);
    expect(keys.find((k) => k.id === "gemini")).toMatchObject({
      connected: true,
      source: "saved",
      keyHint: "••••GEMI",
      model: "gemini-3.8-flash",
    });
    expect(keys.filter((k) => k.connected)).toHaveLength(1);
    const audits = await withTx(systemCtx("teste"), (tx) =>
      many<{ m: string }>(tx, "SELECT metadata::text AS m FROM audit_logs WHERE organization_id = $1", [
        owner.organizationId,
      ]),
    );
    expect(audits.map((a) => a.m).join()).not.toContain(KEYS.gemini);

    expect((await getProvider(owner.organizationId, "planner.ideas"))?.id).toBe("gemini");
    expect(await providerStatus(owner.organizationId)).toMatchObject({ configured: true, provider: "gemini" });
    const ai = (await healthChecks(owner.organizationId)).checks.find((c) => c.name === "Provedor de IA");
    expect(ai?.ok).toBe(true);
  });

  it("não vaza entre organizações, nem copiando a linha no banco", async () => {
    simulateAiNetwork();
    const a = await newOrg("A");
    const b = await newOrg("B");
    await saveAiKey(a.owner, "muse", { key: KEYS.muse });
    expect(await listConnectedAis(b.owner.organizationId)).toEqual([]);
    expect((await listAiKeys(b.owner)).some((k) => k.connected)).toBe(false);
    const seen = await withTx(userCtx(b.owner.userId), (tx) => many(tx, "SELECT * FROM ai_keys"));
    expect(seen).toEqual([]);
    await withTx(systemCtx("teste"), (tx) =>
      tx.query(
        "INSERT INTO ai_keys (organization_id, provider, key_sealed, key_hint) SELECT $2, provider, key_sealed, key_hint FROM ai_keys WHERE organization_id = $1",
        [a.owner.organizationId, b.owner.organizationId],
      ),
    );
    expect(await listConnectedAis(b.owner.organizationId)).toEqual([]);
    expect((await listAiKeys(b.owner)).find((k) => k.id === "muse")).toMatchObject({
      connected: false,
      problem: expect.stringMatching(/APP_SECRET_KEY/),
    });
    expect((await providerStatus(b.owner.organizationId)).detail).toMatch(/Muse não abre/);
  });

  it("só a administração mexe nas chaves e nas tarefas, no serviço e no banco", async () => {
    simulateAiNetwork();
    const { owner } = await newOrg();
    await saveAiKey(owner, "openai", { key: KEYS.openai });
    const editor = await addMember(owner, "editor");
    for (const attempt of [
      () => listAiKeys(editor),
      () => saveAiKey(editor, "gemini", { key: KEYS.gemini }),
      () => removeAiKey(editor, "openai"),
      () => testAiKey(editor, "openai"),
      () => saveAiRoute(editor, "custom", null),
    ])
      await expect(attempt()).rejects.toBeInstanceOf(ForbiddenError);
    const rows = await withTx(userCtx(editor.userId), (tx) => many(tx, "SELECT * FROM ai_keys"));
    expect(rows).toEqual([]);
    await expect(
      withTx(userCtx(editor.userId), (tx) =>
        tx.query("INSERT INTO ai_routes (organization_id, task_key, primary_provider) VALUES ($1, 'custom', 'muse')", [
          owner.organizationId,
        ]),
      ),
    ).rejects.toThrow(/row-level security/);
    // A criação usa as IAs conectadas sem ver as chaves.
    expect((await listConnectedAis(editor.organizationId)).map((c) => c.id)).toEqual(["openai"]);
    expect(JSON.stringify(await listConnectedAis(editor.organizationId))).not.toContain(KEYS.openai);
  });

  it("recusa chave incompleta, de outra IA, IA ou modelo desconhecidos e falta de APP_SECRET_KEY", async () => {
    simulateAiNetwork();
    const { owner } = await newOrg();
    for (const [id, raw, text] of [
      ["gemini", { key: "curta" }, /incompleta/],
      ["gemini", { key: `${KEYS.gemini} com espaço` }, /incompleta/],
      ["gemini", { key: KEYS.anthropic }, /parece ser do Claude/],
      ["gemini", {}, /Cole a chave/],
      ["gemini", { key: KEYS.gemini, model: "gemini-inventado" }, /Modelo desconhecido/],
      ["outra", { key: KEYS.gemini }, /IA desconhecida/],
    ] as const) {
      const e = await saveAiKey(owner, id, raw).catch((x) => x);
      expect(e).toBeInstanceOf(ValidationError);
      expect(e.message).toMatch(text);
    }
    const secret = process.env.APP_SECRET_KEY;
    delete process.env.APP_SECRET_KEY;
    resetEnvCache();
    try {
      await expect(saveAiKey(owner, "gemini", { key: KEYS.gemini })).rejects.toThrow(/APP_SECRET_KEY/);
    } finally {
      process.env.APP_SECRET_KEY = secret;
      resetEnvCache();
    }
  });

  it("troca só o modelo sem pedir a chave de novo, e remover desconecta", async () => {
    simulateAiNetwork();
    const { owner } = await newOrg();
    await saveAiKey(owner, "anthropic", { key: KEYS.anthropic });
    expect((await getProvider(owner.organizationId, "custom"))?.model).toBe("claude-opus-5-5");
    await saveAiKey(owner, "anthropic", { model: "claude-haiku-5-5" });
    expect((await getProvider(owner.organizationId, "custom"))?.model).toBe("claude-haiku-5-5");
    await removeAiKey(owner, "anthropic");
    expect(await getProvider(owner.organizationId, "custom")).toBeNull();
    await expect(testAiKey(owner, "anthropic")).rejects.toBeInstanceOf(ProviderNotConfiguredError);
  });

  it("chave do servidor tem prioridade sobre a salva", async () => {
    let net = simulateAiNetwork();
    const { owner } = await newOrg();
    await saveAiKey(owner, "openai", { key: KEYS.openai, model: "gpt-6-astra" });
    net = simulateAiNetwork({ OPENAI_API_KEY: "sk-proj-do-servidor-0001" });
    expect((await listAiKeys(owner)).find((k) => k.id === "openai")).toMatchObject({
      source: "env",
      keyHint: "••••0001",
      model: "gpt-6.1-sol",
    });
    await expect(saveAiKey(owner, "openai", { key: KEYS.openai })).rejects.toThrow(/OPENAI_API_KEY/);
    expect(await testAiKey(owner, "openai")).toMatchObject({ ok: true, model: "gpt-6.1-sol" });
    expect(new Headers(net.calls[0]!.init.headers).get("authorization")).toBe("Bearer sk-proj-do-servidor-0001");
  });

  it("testa a chave com uma chamada real e devolve o motivo da falha", async () => {
    const net = simulateAiNetwork();
    const { owner } = await newOrg();
    for (const id of ["anthropic", "openai", "gemini", "muse"] as const) {
      await saveAiKey(owner, id, { key: KEYS[id] });
      expect(await testAiKey(owner, id), id).toMatchObject({ ok: true });
      net.behavior[id] = 401;
      const failed = await testAiKey(owner, id);
      expect(failed.ok).toBe(false);
      expect(failed.detail).toMatch(/recusada/);
      expect(net.count(id)).toBe(2);
    }
  });

  it("demonstração e IA desligada não usam as chaves salvas", async () => {
    simulateAiNetwork();
    const { owner } = await newOrg();
    await saveAiKey(owner, "gemini", { key: KEYS.gemini });
    simulateAiNetwork({ AI_PROVIDER: "demo" });
    expect(await providerStatus(owner.organizationId)).toMatchObject({ provider: "demo", isDemo: true });
    simulateAiNetwork({ AI_PROVIDER: "none" });
    expect(await providerStatus(owner.organizationId)).toMatchObject({ configured: false });
    simulateAiNetwork({ AI_PROVIDER: "demo", NODE_ENV: "production" });
    expect(await getProvider(owner.organizationId, "custom")).toBeNull();
  });
});

describe("qual IA faz o quê", () => {
  it("salva, volta ao automático e recusa reserva igual, tarefa e modelo desconhecidos", async () => {
    simulateAiNetwork();
    const { owner } = await newOrg();
    await saveAiKey(owner, "anthropic", { key: KEYS.anthropic });
    await saveAiKey(owner, "gemini", { key: KEYS.gemini });
    const of = async (key: string) => (await listAiRoutes(owner)).find((r) => r.key === key)!;
    expect(await of("copywriter.social")).toMatchObject({
      route: null,
      current: [{ id: "anthropic" }, { id: "gemini" }],
    });
    await saveAiRoute(owner, "copywriter.social", {
      primary: { id: "gemini", model: null },
      fallback: { id: "anthropic", model: "claude-sonnet-5-6" },
    });
    expect((await of("copywriter.social")).current).toEqual([
      { id: "gemini", model: "gemini-3.8-flash" },
      { id: "anthropic", model: "claude-sonnet-5-6" },
    ]);
    // As outras tarefas seguem no automático.
    expect((await of("planner.ideas")).route).toBeNull();
    // Campanhas (etapas futuras) entram pela mesma tabela.
    await saveAiRoute(owner, "traffic.verdict", { primary: { id: "gemini", model: null }, fallback: null });
    expect((await getProvider(owner.organizationId, "traffic.verdict"))?.id).toBe("gemini");
    expect((await of("traffic.verdict")).current).toHaveLength(1);

    await saveAiRoute(owner, "copywriter.social", null);
    expect((await of("copywriter.social")).route).toBeNull();

    const primary = { id: "gemini", model: null } as const;
    await expect(saveAiRoute(owner, "custom", { primary, fallback: primary })).rejects.toThrow(/outra IA/);
    await expect(saveAiRoute(owner, "inventada", { primary, fallback: null })).rejects.toThrow(/Tarefa/);
    await expect(
      saveAiRoute(owner, "custom", { primary: { id: "gemini", model: "x-y" }, fallback: null }),
    ).rejects.toThrow(/Modelo desconhecido/);
  });
});

describe("tarifas dos novos modelos", () => {
  const priceAt = (organizationId: string, provider: string, model: string) =>
    withTx(systemCtx("teste"), (tx) => currentPrice(tx, organizationId, provider, model));

  it("a migration completa organizações existentes sem duplicar e respeita a tarifa já cadastrada", async () => {
    const { owner } = await newOrg();
    const org = owner.organizationId;
    const insert = ["0009_multi_ai", "0018_ad_creatives"]
      .map((name) => fs.readFileSync(`db/migrations/${name}.sql`, "utf8"))
      .map((sql) => sql.slice(sql.indexOf("INSERT INTO provider_prices")))
      .join("\n");
    const list = () =>
      withTx(systemCtx("teste"), (tx) =>
        many<{ k: string }>(
          tx,
          `SELECT concat_ws('|', provider, model, input_usd_per_mtok, output_usd_per_mtok, cache_read_usd_per_mtok, cache_write_usd_per_mtok) AS k
           FROM provider_prices WHERE organization_id = $1 ORDER BY 1`,
          [org],
        ),
      );
    const fresh = await list();
    await withTx(systemCtx("teste"), async (tx) => {
      await tx.query(
        `DELETE FROM provider_prices WHERE organization_id = $1
         AND (provider IN ('muse', 'gemini') OR model IN ('gpt-image-2.6-flare', 'claude-opus-5-6', 'claude-sonnet-5-6', 'claude-sonnet-5-5', 'claude-sonnet-5', 'claude-haiku-5-5'))`,
        [org],
      );
      await tx.query(
        "INSERT INTO provider_prices (organization_id, provider, model, input_usd_per_mtok, output_usd_per_mtok, source) VALUES ($1, 'muse', 'muse-spark-1.3', 9, 9, 'contrato')",
        [org],
      );
      await tx.query(insert);
      await tx.query(insert);
    });
    expect(Number((await priceAt(org, "muse", "muse-spark-1.3"))!.input_usd_per_mtok)).toBe(9);
    // Mesmas tarifas de uma organização nova (DEFAULT_PRICES), fora a que já existia.
    const other = (rows: Array<{ k: string }>) => rows.map((r) => r.k).filter((k) => !k.startsWith("muse|"));
    expect(other(await list())).toEqual(other(fresh));
  });

  it("Gemini: preço de 2026 até a virada e o novo a partir de 01/01/2027", async () => {
    const { owner } = await newOrg();
    const at = (when: string) =>
      withTx(systemCtx("teste"), (tx) =>
        one<{ input: string; output: string }>(
          tx,
          `SELECT input_usd_per_mtok::float AS input, output_usd_per_mtok::float AS output FROM provider_prices
           WHERE organization_id = $1 AND model = 'gemini-3.8-flash' AND effective_from <= $2::timestamptz
           ORDER BY effective_from DESC, created_at DESC LIMIT 1`,
          [owner.organizationId, when],
        ),
      );
    expect(await at("2026-12-31T23:59:59Z")).toEqual({ input: 0.75, output: 3.75 });
    expect(await at("2027-01-01T00:00:00Z")).toEqual({ input: 1.5, output: 7.5 });
  });
});
