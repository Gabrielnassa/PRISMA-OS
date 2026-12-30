import { expect, test } from "@playwright/test";
import JSZip from "jszip";
import { ADMIN, login, png, shot } from "./helpers";

/**
 * Teste de aceitação da primeira entrega (seções 27 e 30): cadastrar cliente,
 * configurar a marca, pedir conteúdo, gerar texto, criar carrossel, editar,
 * verificar qualidade, aprovar a versão exata, exportar e consultar o histórico.
 */
test("ciclo completo: briefing → texto → arte → revisão → aprovação → exportação", async ({ page }) => {
  // Erro devolvido pelo servidor não apaga o que foi digitado.
  await page.goto("/login");
  await page.getByLabel("E-mail").fill(ADMIN.email);
  await page.getByLabel("Senha").fill("senha-incorreta-123");
  await page.getByRole("button", { name: "Entrar" }).click();
  await expect(page.getByRole("alert")).toBeVisible();
  await expect(page.getByLabel("E-mail")).toHaveValue(ADMIN.email);

  await login(page);
  await shot(page, "01-dashboard-vazio");

  // 1. Cliente
  await page.goto("/clientes");
  await page.getByLabel("Nome do cliente").fill("Clínica Bem Viver");
  await page.getByLabel("Segmento").fill("Saúde");
  await page.getByRole("button", { name: "Cadastrar cliente" }).click();
  await expect(page).toHaveURL(/\/clientes\/[0-9a-f-]+\?aba=marca/);
  const clientUrl = page.url().split("?")[0]!;

  // 2. Arquivos: logotipo e foto real (gerados localmente)
  await page.goto(`${clientUrl}?aba=arquivos`);
  await page.locator("#files").setInputFiles({
    name: "logo.png",
    mimeType: "image/png",
    buffer: png(
      600,
      200,
      '<rect width="600" height="200" fill="#0f766e"/><circle cx="100" cy="100" r="60" fill="#ffffff"/>',
    ),
  });
  await page.getByLabel("Tipo").selectOption("logo");
  await page.getByRole("button", { name: "Enviar" }).click();
  await expect(page.getByText("logo.png: enviado")).toBeVisible();
  await page.locator("#files").setInputFiles({
    name: "equipe.png",
    mimeType: "image/png",
    buffer: png(
      1400,
      1400,
      '<rect width="1400" height="1400" fill="#7d8f99"/><circle cx="700" cy="560" r="300" fill="#e8dccb"/><rect x="300" y="900" width="800" height="400" rx="40" fill="#3f4b52"/>',
    ),
  });
  await page.getByLabel("Tipo").selectOption("image");
  await page.getByLabel("Descrição (texto alternativo)").fill("Equipe da clínica na recepção");
  await page.getByLabel("Origem / licença").fill("Foto própria do cliente");
  await page.getByRole("button", { name: "Enviar" }).click();
  await expect(page.getByText("equipe.png: enviado")).toBeVisible();
  await shot(page, "02-arquivos");

  // 3. Perfil da marca
  await page.goto(`${clientUrl}?aba=marca`);
  await page.getByLabel("Público-alvo").fill("Famílias do bairro que buscam atendimento próximo e humano.");
  await page.getByLabel("Proposta de valor").fill("Atendimento acolhedor com agenda flexível.");
  await page.getByLabel("Tom de voz").fill("Acolhedor, claro e sem jargão técnico.");
  await page.getByLabel("Termos proibidos").fill("milagre, cura garantida");
  await page.locator("#c-primary").fill("#0f766e");
  await page.locator("#c-accent").fill("#b45309");
  await page.locator("#c-background").fill("#f8fafc");
  await page.locator("#c-text").fill("#0f172a");
  await page.getByLabel("Fonte dos títulos").selectOption("nunito");
  await page.getByLabel("Logotipo").selectOption({ label: "logo.png (logotipo)" });
  await page.getByLabel("Instagram", { exact: true }).fill("@bemviver");
  await page.getByText("Identidade visual definida").click();
  await page.getByRole("button", { name: "Salvar perfil da marca" }).click();
  await expect(page.getByText("Perfil da marca salvo.")).toBeVisible();
  await shot(page, "03-perfil-da-marca");

  // 4. Pedido de conteúdo (carrossel)
  await page.goto(`/criar?cliente=${clientUrl.split("/").pop()}`);
  await page.getByLabel("Formato").selectOption("carousel");
  await page.getByLabel("Número de lâminas").fill("4");
  await page.getByLabel("Título interno da pauta").fill("Cuidados com a saúde no inverno");
  await page
    .getByLabel("Briefing", { exact: true })
    .fill(
      "Dicas práticas para a família se cuidar no inverno. Hidratação também importa no frio. Vacinação em dia protege todos. Procure atendimento ao notar febre persistente.",
    );
  await page.getByLabel("CTA desejado").fill("Agende pelo WhatsApp");
  await page.getByRole("checkbox", { name: /Equipe da clínica/ }).check({ force: true });
  await shot(page, "04-central-de-criacao");
  // Em produção o provedor de demonstração é bloqueado: o fluxo segue pelo template, sem IA.
  const prod = process.env.E2E_PROD === "1";
  if (prod) {
    await expect(page.getByRole("button", { name: "Gerar com IA" })).toBeDisabled();
    await page.getByRole("button", { name: "Montar manualmente" }).click();
  } else {
    await page.getByRole("button", { name: "Gerar rascunho" }).click();
  }
  await expect(page).toHaveURL(/\/conteudos\/[0-9a-f-]+$/);
  const contentUrl = page.url();

  // 5. Geração assíncrona pelo worker → Em revisão (ou rascunho manual)
  if (!prod) {
    await expect(page.getByText("Em revisão").first()).toBeVisible({ timeout: 90_000 });
    await expect(page.getByText("Rascunho de demonstração", { exact: true })).toBeVisible();
  }
  await expect(page.getByAltText("Pré-visualização da lâmina 1")).toBeVisible({ timeout: 30_000 });
  await shot(page, "05-editor");
  if (prod) {
    const texts = ["Hidratação também importa no frio", "Vacinação em dia protege todos", "Agende pelo WhatsApp"];
    for (let i = 0; i < texts.length; i++) {
      await page
        .getByRole("tab")
        .nth(i + 1)
        .click();
      await page.locator("#f-title").fill(texts[i]!);
    }
    await page.getByRole("tab").first().click();
    await page
      .locator("#caption")
      .fill("Cuidados simples para a família atravessar o inverno com saúde. Agende pelo WhatsApp.");
  }

  // 6. Edição manual → nova versão
  const title = page.locator("#f-title");
  await title.fill("Inverno com saúde: 3 cuidados simples");
  await page.locator("#f-kicker").fill("Guia rápido");
  await page.getByLabel("Nota da alteração (opcional)").fill("Título mais direto");
  await page.getByRole("button", { name: "Salvar nova versão" }).click();
  await expect(page.getByText("Versão 2 salva.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Salvar nova versão" })).toBeDisabled();

  // Descartar depois de adicionar uma lâmina mantém o editor utilizável.
  await page.getByRole("tab").last().click();
  await page.getByRole("button", { name: "+ Lâmina" }).click();
  await expect(page.getByRole("tab")).toHaveCount(5);
  await page.getByRole("button", { name: "Descartar alterações" }).click();
  await expect(page.getByRole("tab")).toHaveCount(4);
  await expect(page.getByRole("tab").last()).toHaveAttribute("aria-selected", "true");
  await page.locator("#f-title").fill("Agende pelo WhatsApp hoje");
  await expect(page.locator("#f-title")).toHaveValue("Agende pelo WhatsApp hoje");
  // Sair pelo menu com alterações não salvas pede confirmação.
  page.once("dialog", (d) => void d.dismiss());
  await page.getByRole("navigation", { name: "Navegação principal" }).getByRole("link", { name: "Conteúdos" }).click();
  await expect(page).toHaveURL(contentUrl);
  await page.getByRole("button", { name: "Descartar alterações" }).click();
  await page.getByRole("tab").first().click();

  // 7. Controle de qualidade sem críticos e envio para aprovação
  await expect(page.getByText("Sem críticos").first()).toBeVisible();
  await page.getByRole("button", { name: "Solicitar aprovação" }).click();
  await expect(page.getByText("Aguardando aprovação da versão 2")).toBeVisible();

  // 8a. Link para o cliente aprovar sem login: página pública com a peça.
  await page.getByRole("button", { name: "Gerar link para o cliente" }).click();
  const linkText = (await page.locator("code").filter({ hasText: "/aprovar/" }).textContent())!;
  const publicPath = new URL(linkText).pathname;
  await expect(page.getByRole("link", { name: "Enviar pelo WhatsApp" })).toHaveAttribute("href", /wa\.me/);
  const visitor = await page.context().browser()!.newContext();
  const client = await visitor.newPage();
  await client.goto(`http://localhost:${process.env.E2E_PORT ?? 3100}${publicPath}`);
  await expect(client.getByRole("heading", { name: "Cuidados com a saúde no inverno" })).toBeVisible();
  await expect(client.getByRole("button", { name: "Aprovar" })).toBeVisible();
  const slide = await client.request.get(
    `http://localhost:${process.env.E2E_PORT ?? 3100}/api/publico/aprovacao/${publicPath.split("/").pop()}/0`,
  );
  expect(slide.headers()["content-type"]).toBe("image/png");

  // 8. Aprovação vinculada à versão exata
  await page.getByLabel("Comentário da decisão").fill("Aprovado para publicação.");
  await page.getByRole("button", { name: "Aprovar versão 2" }).click();
  await expect(page.getByText("Versão aprovada", { exact: true })).toBeVisible();
  // O cliente vê a decisão da equipe no mesmo link.
  await client.reload();
  await expect(client.getByText("Aprovada", { exact: true })).toBeVisible();
  await visitor.close();
  // Publicar: sem contas conectadas, a tela orienta a conectar.
  await expect(page.getByText("Nenhuma conta conectada para este cliente.")).toBeVisible();
  await shot(page, "06-aprovado");

  // 9. Exportação da versão aprovada (PNGs reais + legenda)
  const contentId = contentUrl.split("/").pop()!;
  const res = await page.request.get(`/api/contents/${contentId}/export?format=zip`);
  expect(res.status()).toBe(200);
  expect(res.headers()["content-type"]).toContain("application/zip");
  const zip = await JSZip.loadAsync(await res.body());
  const pngs = Object.keys(zip.files).filter((f) => f.endsWith(".png"));
  expect(pngs).toHaveLength(4);
  expect(pngs.every((f) => f.includes("-v2-aprovado"))).toBe(true);
  const first = await zip.file(pngs.sort()[0]!)!.async("nodebuffer");
  expect(first.readUInt32BE(16)).toBe(1080);
  expect(first.readUInt32BE(20)).toBe(1350);

  // 10. Histórico: versões, aprovação e auditoria
  await page.reload();
  await expect(page.getByText("Aprovado", { exact: true }).first()).toBeVisible();
  await expect(page.getByText("Exportação da versão aprovada")).toBeVisible();
  await page.getByRole("link", { name: "Comparar com v1" }).click();
  await expect(page.getByText("Comparação: v1 → v2")).toBeVisible();
  await expect(page.getByText(/Lâmina 1: título/).first()).toBeVisible();

  // 11. Dashboard reflete os dados reais
  await page.goto("/");
  const approvedStat = page.getByText("Aprovados", { exact: true }).first().locator("..");
  await expect(approvedStat).toContainText("1");
  await shot(page, "07-dashboard");
  // Filtros: o carrossel é do Instagram; filtrando por LinkedIn, nada aparece como aprovado.
  await page.getByLabel("Canal").selectOption("linkedin");
  await page.getByRole("button", { name: "Filtrar" }).click();
  await expect(page).toHaveURL(/canal=linkedin/);
  await expect(page.getByText("Aprovados", { exact: true }).first().locator("..")).toContainText("0");

  // 12. Entrega do mês: a peça aprovada sai num ZIP só, numa pasta com imagens e legenda.
  await page.goto("/");
  const entrega = page.getByRole("link", { name: /Entrega \(1\)/ });
  await expect(entrega).toBeVisible();
  const zipRes = await page.request.get((await entrega.getAttribute("href"))!);
  expect(zipRes.status()).toBe(200);
  const delivery = await JSZip.loadAsync(await zipRes.body());
  const names = Object.keys(delivery.files);
  expect(names).toContain("LEIA-ME.txt");
  expect(names.some((n) => /^01 .*\/01\.png$/.test(n))).toBe(true);
  expect(names.some((n) => /^01 .*\/legenda\.txt$/.test(n))).toBe(true);

  // 13. Duplicar a peça aprovada cria um rascunho novo, sem mexer na original.
  await page.goto(contentUrl);
  await page.getByRole("button", { name: "Duplicar peça" }).click();
  await expect(page).toHaveURL(/\/conteudos\/[0-9a-f-]+$/);
  await expect(page).not.toHaveURL(contentUrl);
  await expect(page.getByRole("heading", { name: /^Cópia de / })).toBeVisible();
  await expect(page.getByRole("button", { name: "Copiar legenda" })).toBeVisible();
});
