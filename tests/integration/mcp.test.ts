import crypto from "node:crypto";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { describe, expect, it } from "vitest";
import { systemCtx, withTx } from "../../src/server/db";
import type { AuthContext } from "../../src/server/auth/types";
import { ASSISTANT_TOOLS } from "../../src/server/mcp/tools";
import {
  approve,
  denyUrl,
  exchangeToken,
  isAllowedRedirect,
  listConnections,
  readAuthorizeRequest,
  redirectMatches,
  registerClient,
  resolveAccessToken,
  revokeConnection,
  type TokenResponse,
} from "../../src/server/mcp/oauth";
import { createClient, listClients } from "../../src/server/services/clients";
import { createLead } from "../../src/server/services/leads";
import { listContents } from "../../src/server/services/content";
import { DELETE, GET, OPTIONS, POST } from "../../src/app/api/mcp/route";
import { POST as REGISTER } from "../../src/app/api/oauth/registrar/route";
import { POST as TOKEN } from "../../src/app/api/oauth/token/route";
import { GET as SERVER_META } from "../../src/app/.well-known/oauth-authorization-server/[[...path]]/route";
import { GET as RESOURCE_META } from "../../src/app/.well-known/oauth-protected-resource/[[...path]]/route";
import { addMember, newOrg } from "./helpers";

const BASE = "https://prisma.teste.example";
const CALLBACK = "https://claude.ai/api/mcp/auth_callback";
const verifier = "v".repeat(64);
const challenge = crypto.createHash("sha256").update(verifier).digest("base64url");

async function authorize(auth: AuthContext, write = true) {
  const app = await registerClient({ client_name: "Claude", redirect_uris: [CALLBACK] });
  const request = await readAuthorizeRequest({
    client_id: app.id,
    redirect_uri: CALLBACK,
    response_type: "code",
    code_challenge: challenge,
    code_challenge_method: "S256",
    scope: "ler escrever",
    state: "abc",
    resource: `${BASE}/api/mcp`,
  });
  const back = new URL(await approve(auth, request, write));
  expect(back.origin + back.pathname).toBe(CALLBACK);
  expect(back.searchParams.get("state")).toBe("abc");
  expect(back.searchParams.get("iss")).toBe(BASE);
  return { app, code: back.searchParams.get("code")!, request };
}
const codeForm = (clientId: string, code: string, extra: Record<string, string> = {}) =>
  new URLSearchParams({
    grant_type: "authorization_code",
    client_id: clientId,
    code,
    redirect_uri: CALLBACK,
    code_verifier: verifier,
    resource: `${BASE}/api/mcp`,
    ...extra,
  });
const refreshForm = (clientId: string, token: string) =>
  new URLSearchParams({ grant_type: "refresh_token", client_id: clientId, refresh_token: token });
async function connect(auth: AuthContext, write = true): Promise<TokenResponse & { clientId: string }> {
  const { app, code } = await authorize(auth, write);
  return { ...(await exchangeToken(codeForm(app.id, code))), clientId: app.id };
}

/** Cliente oficial do MCP ligado direto na rota, sem rede. */
async function client(token: string, versions?: string[]) {
  const routes: typeof fetch = async (input, init) => {
    const req = new Request(input as string, init);
    if (req.method === "POST") return POST(req);
    if (req.method === "DELETE") return DELETE(req);
    return GET(req);
  };
  const c = new Client(
    { name: "teste", version: "1" },
    versions ? { supportedProtocolVersions: versions } : { versionNegotiation: { mode: "auto" } },
  );
  await c.connect(
    new StreamableHTTPClientTransport(new URL(`${BASE}/api/mcp`), {
      fetch: routes,
      requestInit: { headers: { authorization: `Bearer ${token}` } },
    }),
  );
  return c;
}
const textOf = (r: unknown) => (r as { content: Array<{ text: string }> }).content[0]!.text;

describe("login do assistente", () => {
  it("publica os endereços e pede login a quem chega sem chave", async () => {
    const res = await POST(new Request(`${BASE}/api/mcp`, { method: "POST", body: "{}" }));
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toBe(
      `Bearer resource_metadata="${BASE}/.well-known/oauth-protected-resource/api/mcp", scope="ler escrever"`,
    );
    expect(await RESOURCE_META().json()).toMatchObject({ resource: `${BASE}/api/mcp`, authorization_servers: [BASE] });
    expect(await SERVER_META().json()).toMatchObject({
      issuer: BASE,
      authorization_endpoint: `${BASE}/conectar`,
      code_challenge_methods_supported: ["S256"],
    });
    expect(OPTIONS().status).toBe(204);
  });

  it("só devolve o acesso para endereços conhecidos", async () => {
    expect(isAllowedRedirect(CALLBACK)).toBe(true);
    expect(isAllowedRedirect("http://localhost:51234/callback")).toBe(true);
    for (const bad of [
      "https://claude.ai.golpe.com/api/mcp/auth_callback",
      "https://claude.ai/outra",
      "http://claude.ai/api/mcp/auth_callback",
      "https://site.com/x",
      "javascript:alert(1)",
      "https://a@claude.ai/api/mcp/auth_callback",
    ])
      expect(isAllowedRedirect(bad), bad).toBe(false);
    expect(redirectMatches(["http://localhost:1/callback"], "http://localhost:9/callback")).toBe(true);
    expect(redirectMatches(["http://localhost:1/callback"], "http://localhost:9/outro")).toBe(false);
    const res = await REGISTER(
      new Request(`${BASE}/api/oauth/registrar`, {
        method: "POST",
        body: JSON.stringify({ client_name: "Golpe", redirect_uris: ["https://golpe.com/x"] }),
      }),
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: "invalid_redirect_uri" });
  });

  it("recusa pedido sem PKCE, com retorno trocado ou para outro servidor", async () => {
    const app = await registerClient({ client_name: "Claude", redirect_uris: [CALLBACK] });
    const ok = {
      client_id: app.id,
      redirect_uri: CALLBACK,
      response_type: "code",
      code_challenge: challenge,
      code_challenge_method: "S256",
    };
    await expect(readAuthorizeRequest({ ...ok, code_challenge_method: "plain" })).rejects.toThrow(/PKCE/);
    await expect(readAuthorizeRequest({ ...ok, redirect_uri: "http://localhost:1/callback" })).rejects.toThrow(
      /não é válido/,
    );
    await expect(readAuthorizeRequest({ ...ok, resource: "https://outro.com/mcp" })).rejects.toThrow(/outro endereço/);
    const r = await readAuthorizeRequest({ ...ok, state: "s" });
    expect(new URL(denyUrl(r)).searchParams.get("error")).toBe("access_denied");
    // Sem escopo pedido, só consulta.
    expect(r.scopes).toEqual(["ler"]);
  });

  it("código e renovação valem uma vez; reuso derruba a conexão", async () => {
    const { owner } = await newOrg();
    const { app, code } = await authorize(owner);
    await expect(exchangeToken(codeForm(app.id, code, { code_verifier: "x".repeat(64) }))).rejects.toThrow(/inválido/);
    const http = await TOKEN(new Request(`${BASE}/t`, { method: "POST", body: codeForm(app.id, code) }));
    const first = (await http.json()) as TokenResponse;
    expect(http.headers.get("cache-control")).toBe("no-store");
    expect((await resolveAccessToken(first.access_token))?.auth.userId).toBe(owner.userId);

    const second = await exchangeToken(refreshForm(app.id, first.refresh_token));
    // Duas janelas renovando juntas: recusa, mas não derruba.
    await expect(exchangeToken(refreshForm(app.id, first.refresh_token))).rejects.toThrow(/Conecte de novo/);
    expect(await resolveAccessToken(second.access_token)).not.toBeNull();
    await withTx(systemCtx("teste"), (tx) =>
      tx.query("UPDATE mcp_tokens SET used_at = now() - interval '5 minutes' WHERE used_at IS NOT NULL"),
    );
    await expect(exchangeToken(refreshForm(app.id, first.refresh_token))).rejects.toThrow();
    expect(await resolveAccessToken(second.access_token)).toBeNull();

    const again = await authorize(owner);
    const t = await exchangeToken(codeForm(again.app.id, again.code));
    await expect(exchangeToken(codeForm(again.app.id, again.code))).rejects.toThrow();
    expect(await resolveAccessToken(t.access_token)).toBeNull();
  });

  it("guarda só o hash e perde o acesso quando a pessoa sai ou encerra", async () => {
    const { owner } = await newOrg();
    const editor = await addMember(owner, "editor");
    await withTx(systemCtx("teste"), (tx) =>
      tx.query("UPDATE users SET must_change_password = false WHERE id = $1", [editor.userId]),
    );
    const t = await connect(editor);
    const { rows } = await withTx(systemCtx("teste"), (tx) =>
      tx.query("SELECT 1 FROM mcp_tokens WHERE token_hash IN ($1, $2)", [t.access_token, t.refresh_token]),
    );
    expect(rows).toHaveLength(0);
    const { owner: stranger } = await newOrg();
    const [conn] = await listConnections(editor);
    await expect(revokeConnection(stranger, conn!.id)).rejects.toThrow(/não encontrada/);
    await withTx(systemCtx("teste"), (tx) =>
      tx.query("UPDATE memberships SET deactivated_at = now() WHERE user_id = $1", [editor.userId]),
    );
    expect(await resolveAccessToken(t.access_token)).toBeNull();
    const mine = await connect(owner);
    await revokeConnection(owner, (await listConnections(owner))[0]!.id);
    expect(await resolveAccessToken(mine.access_token)).toBeNull();
    expect(await listConnections(owner)).toEqual([]);
  });
});

describe("ferramentas pelo cliente oficial", () => {
  it.each([
    ["formato atual", undefined],
    ["formato anterior", ["2025-06-18"]],
  ])("consulta e cria rascunho (%s)", async (_nome, versions) => {
    const { owner } = await newOrg();
    await createClient(owner, { name: "Padaria São João", segment: "Alimentação" });
    const { owner: other } = await newOrg();
    await createClient(other, { name: "Cliente de outra agência", segment: "X" });

    const c = await client((await connect(owner)).access_token, versions);
    const { tools } = await c.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(ASSISTANT_TOOLS.map((t) => t.name).sort());
    expect(tools.find((t) => t.name === "listar_clientes")?.annotations).toMatchObject({ readOnlyHint: true });

    const list = textOf(await c.callTool({ name: "listar_clientes", arguments: {} }));
    expect(list).toContain("Padaria São João");
    expect(list).not.toContain("outra agência");

    const made = await c.callTool({
      name: "criar_rascunho",
      arguments: {
        cliente: "padaria sao joao",
        titulo: "Pão de fermentação natural",
        briefing: "Mostrar o preparo do pão de fermentação natural.",
        formato: "post",
        objetivo: "engagement",
        escreverComIa: false,
      },
    });
    expect(made.isError, textOf(made)).toBeFalsy();
    const pecas = await listContents(owner);
    expect(pecas.items[0]).toMatchObject({ title: "Pão de fermentação natural" });
    expect(["approved", "published"]).not.toContain(pecas.items[0]!.status);

    // Consultor, campanhas, funil e resultados: só leitura, sem dado pessoal de lead.
    const [first] = await listClients(owner);
    await createLead(owner, { clientId: first!.id, name: "Joana Sigilosa", phone: "11987654321", source: "referral" });
    for (const name of ["consultor", "campanhas", "busca_google", "parcerias", "funil", "resultados"]) {
      expect(tools.find((t) => t.name === name)?.annotations).toMatchObject({ readOnlyHint: true });
      const r = await c.callTool({ name, arguments: { cliente: first!.name } });
      expect(r.isError ?? false).toBe(false);
      expect(textOf(r)).not.toMatch(/Joana|987654321/);
    }
    expect(textOf(await c.callTool({ name: "consultor", arguments: {} }))).toContain("comece_por");
    expect(textOf(await c.callTool({ name: "resultados", arguments: { cliente: first!.name } }))).toContain(
      "sem_valor",
    );

    const missing = await c.callTool({ name: "ver_cliente", arguments: { cliente: "Inexistente" } });
    expect(missing.isError).toBe(true);
    expect(textOf(missing)).toContain("Padaria São João");
    await c.close();
  });

  it("só consulta quando a pessoa não liberou rascunhos, e segue o papel dela", async () => {
    const { owner } = await newOrg();
    const c = await client((await connect(owner, false)).access_token);
    const names = (await c.listTools()).tools.map((t) => t.name);
    expect(names).toContain("listar_pecas");
    expect(names).not.toContain("criar_rascunho");
    await expect(c.callTool({ name: "criar_rascunho", arguments: {} })).rejects.toThrow();
    await c.close();

    const viewer = await addMember(owner, "viewer");
    await withTx(systemCtx("teste"), (tx) =>
      tx.query("UPDATE users SET must_change_password = false WHERE id = $1", [viewer.userId]),
    );
    const v = await client((await connect(viewer)).access_token);
    const costs = await v.callTool({ name: "custos_de_ia", arguments: {} });
    expect(costs.isError).toBe(true);
    await v.close();
  });

  it("nenhuma ferramenta aprova, publica, apaga ou muda verba", () => {
    for (const t of ASSISTANT_TOOLS) expect(t.name).not.toMatch(/aprovar|publicar|apagar|excluir|verba|pausar/);
  });
});
