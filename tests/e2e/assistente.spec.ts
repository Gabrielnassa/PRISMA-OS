import crypto from "node:crypto";
import http from "node:http";
import { expect, test } from "@playwright/test";
import { E2E_ENV } from "../../playwright.config";
import { ADMIN } from "./helpers";

const BASE = E2E_ENV.APP_URL;
const CALLBACK = "http://localhost:39999/callback";
const verifier = "a".repeat(50);

/** Conectar um assistente pela tela, sem depender de JavaScript, e consultar pelo MCP. */
test("conecta um assistente, consulta e encerra", async ({ browser, request }) => {
  const reg = await request.post("/api/oauth/registrar", {
    data: { client_name: "Claude", redirect_uris: [CALLBACK] },
  });
  const { client_id } = (await reg.json()) as { client_id: string };
  const query = new URLSearchParams({
    client_id,
    redirect_uri: CALLBACK,
    response_type: "code",
    code_challenge: crypto.createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
    scope: "ler escrever",
    state: "xyz",
    resource: `${BASE}/api/mcp`,
  });

  const signed = await browser.newContext();
  const page = await signed.newPage();
  await page.goto(`/conectar?${query}`);
  await page.getByLabel("E-mail").fill(ADMIN.email);
  await page.locator('input[type="password"]').fill(ADMIN.password);
  await page.getByRole("button", { name: "Entrar" }).click();
  await expect(page.getByRole("heading", { name: "Conectar Claude ao PRISMA OS?" })).toBeVisible();

  const plain = await browser.newContext({ javaScriptEnabled: false, storageState: await signed.storageState() });
  const consent = await plain.newPage();
  let back = "";
  // Recebe o retorno como o Claude Code faz: num endereço local.
  const receiver = http.createServer((req, res) => {
    if (req.url?.startsWith("/callback")) back = `http://localhost:39999${req.url}`;
    res.end("ok");
  });
  await new Promise<void>((ready) => receiver.listen(39999, ready));
  await consent.goto(`/conectar?${query}`);
  await consent.getByRole("button", { name: "Cancelar" }).click();
  await expect.poll(() => back).toContain("error=access_denied");
  await consent.goto(`/conectar?${query}`);
  await consent.getByRole("button", { name: "Conectar" }).click();
  await expect.poll(() => back).toContain("code=pc_");
  receiver.close();
  const code = new URL(back).searchParams.get("code")!;

  const token = await request.post("/api/oauth/token", {
    form: { grant_type: "authorization_code", client_id, code, redirect_uri: CALLBACK, code_verifier: verifier },
  });
  const { access_token } = (await token.json()) as { access_token: string };
  const call = () =>
    request.post("/api/mcp", {
      headers: { authorization: `Bearer ${access_token}`, accept: "application/json, text/event-stream" },
      data: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "situacao_do_mes", arguments: {} } },
    });
  const res = await call();
  expect(res.status(), await res.text()).toBe(200);
  expect(await res.text()).toContain("clientes");

  // Outro site não consegue enviar o formulário em nome da pessoa.
  const forged = await signed.request.post("/api/oauth/autorizar", {
    headers: { origin: "https://golpe.example" },
    form: { query: query.toString(), decisao: "sim" },
  });
  expect(forged.status()).toBe(403);

  await page.goto("/integracoes/assistentes");
  const row = page.getByRole("row", { name: /Claude/ });
  await row.getByRole("button", { name: "Encerrar" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Encerrar" }).click();
  await expect(page.getByText("Nenhum assistente conectado")).toBeVisible();
  expect((await call()).status()).toBe(401);
});
