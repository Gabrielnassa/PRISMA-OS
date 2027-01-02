import crypto from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { createClient } from "../../src/server/services/clients";
import { createContent, decideApproval, getContent, submitForApproval } from "../../src/server/services/content";
import { uploadMedia } from "../../src/server/services/media";
import {
  createApprovalLink,
  createClientApprovalLink,
  decideByLink,
  getPublicApproval,
  renderPublicSlide,
} from "../../src/server/services/approval-links";
import { createWebhook, isAllowedWebhookUrl } from "../../src/server/services/webhooks";
import { saveSmtp, setMailSender, type MailMessage } from "../../src/server/services/email";
import { calendarFeedIcs, createCalendarFeed } from "../../src/server/services/calendar-feed";
import { proposeEditorialPlan, currentMonth } from "../../src/server/services/editorial";
import { setPackage } from "../../src/server/services/packages";
import { saveAppCredentials } from "../../src/server/services/integration-apps";
import { finishConnection, listAccounts, startConnection } from "../../src/server/services/social-accounts";
import { listPublications, schedulePublications } from "../../src/server/services/publications";
import { processNextJob } from "../../src/server/jobs/worker";
import { setSocialFetch } from "../../src/server/integrations/social/http";
import { ValidationError } from "../../src/server/errors";
import { addMember, newOrg } from "./helpers";
import { bodyOf, fakeFetch } from "../support/fake-fetch";
import type { AuthContext } from "../../src/server/auth/types";

afterEach(() => {
  setSocialFetch(undefined);
  setMailSender(undefined);
});

async function drain() {
  while (await processNextJob("teste-entregas")) {
    // processa a fila
  }
}

async function pieceAwaitingApproval(owner: AuthContext, clientId: string) {
  const { contentId } = await createContent(owner, {
    clientId,
    title: "Mega da Virada",
    channel: "instagram",
    format: "post",
    objective: "conversion",
    briefing: { text: "Bolão da Mega da Virada na loja, cotas a partir de dez reais.", cta: "Garanta sua cota" },
    slideCount: 1,
    mode: "ai",
    requestId: crypto.randomUUID(),
  });
  await drain();
  const piece = await getContent(owner, contentId);
  const { approvalId } = await submitForApproval(owner, contentId, {
    versionId: piece.current!.id,
    note: "Confere o valor da cota",
    noteForClient: true,
  });
  return { contentId, approvalId };
}

describe("aprovação pelo cliente por link", () => {
  it("mostra a versão enviada, registra a decisão com o nome do cliente e não aceita de novo", async () => {
    const { owner } = await newOrg();
    const { id: clientId } = await createClient(owner, { name: "Coli Loterias" });
    const { contentId, approvalId } = await pieceAwaitingApproval(owner, clientId);
    const link = await createApprovalLink(owner, approvalId);
    expect(link.url).toMatch(/^https:\/\/prisma\.teste\.example\/aprovar\/[A-Za-z0-9_-]{30,}$/);
    const token = link.url.split("/").pop()!;

    const view = await getPublicApproval(token);
    expect(view).toMatchObject({ scope: "single", clientName: "Coli Loterias" });
    expect(view!.items).toHaveLength(1);
    expect(view!.items[0]).toMatchObject({
      title: "Mega da Virada",
      status: "pending",
      requestNote: "Confere o valor da cota",
      slideCount: 1,
    });
    const png = await renderPublicSlide(token, 0);
    expect(png!.subarray(1, 4).toString()).toBe("PNG");
    expect(await renderPublicSlide(token, 5)).toBeNull();
    expect(await getPublicApproval("token-que-nao-existe-123456789")).toBeNull();

    await expect(decideByLink(token, { decision: "rejected", name: "Maria", note: "" })).rejects.toBeInstanceOf(
      ValidationError,
    );
    await decideByLink(token, { decision: "approved", name: "Maria Coli", note: "Pode postar" });
    const piece = await getContent(owner, contentId);
    expect(piece.status).toBe("approved");
    expect(piece.approvals[0]).toMatchObject({
      status: "approved",
      decidedByName: "Maria Coli (cliente, pelo link gerado por Pessoa Dona)",
      decisionNote: "Pode postar",
    });
    expect((await getPublicApproval(token))!.items[0]!.status).toBe("approved");
    await expect(decideByLink(token, { decision: "approved", name: "Maria Coli" })).rejects.toThrow(
      /já foi respondido/,
    );
    await expect(createApprovalLink(owner, approvalId)).rejects.toThrow(/já foi decidido/);

    // Outra organização não gera link para o pedido.
    const other = await newOrg("Outra");
    await expect(createApprovalLink(other.owner, approvalId)).rejects.toThrow();
  });

  it("o que é da equipe não sai no link: observação interna, nome e comentário de quem decidiu por dentro", async () => {
    const { owner } = await newOrg();
    const { id: clientId } = await createClient(owner, { name: "Coli Loterias" });
    const { contentId, approvalId } = await pieceAwaitingApproval(owner, clientId);
    const token = (await createClientApprovalLink(owner, clientId)).url.split("/").pop()!;
    await decideApproval(owner, approvalId, { decision: "rejected", note: "NOTA INTERNA: redação fraca" });
    const seen = (await getPublicApproval(token))!;
    expect(seen.items[0]).toMatchObject({
      status: "rejected",
      byClient: false,
      decidedByName: null,
      decisionNote: null,
    });

    const piece = await getContent(owner, contentId);
    await submitForApproval(owner, contentId, { versionId: piece.current!.id, note: "INTERNO: cliente difícil" });
    const again = (await getPublicApproval(token))!;
    expect(again.items.find((i) => i.status === "pending")).toMatchObject({ requestNote: "" });
    expect(JSON.stringify(again)).not.toMatch(/INTERN|Pessoa Dona/);
  });

  it("pedido de ajuste do cliente reprova e vira sugestão na memória", async () => {
    const { owner } = await newOrg();
    const { id: clientId } = await createClient(owner, { name: "Coli Loterias" });
    const { contentId, approvalId } = await pieceAwaitingApproval(owner, clientId);
    const token = (await createApprovalLink(owner, approvalId)).url.split("/").pop()!;
    await decideByLink(token, { decision: "rejected", name: "João", note: "O valor da cota é quinze reais." });
    expect((await getContent(owner, contentId)).status).toBe("rejected");
    // No relatório, ajuste pedido pelo link não conta como aprovação do cliente.
    const { monthlyReport } = await import("../../src/server/services/reports");
    expect((await monthlyReport(owner, clientId, currentMonth())).approvals).toMatchObject({
      approved: 0,
      adjustments: 1,
      byClient: 0,
    });
  });
});

describe("link do mês (todas as peças do cliente)", () => {
  it("mostra as pendentes do cliente, decide peça por peça e não alcança outro cliente", async () => {
    const { owner } = await newOrg();
    const { id: clientId } = await createClient(owner, { name: "Coli Loterias" });
    const { id: otherClient } = await createClient(owner, { name: "Padaria" });
    await expect(createClientApprovalLink(owner, clientId)).rejects.toThrow(/Nada deste cliente/);
    const first = await pieceAwaitingApproval(owner, clientId);
    const second = await pieceAwaitingApproval(owner, clientId);
    const foreign = await pieceAwaitingApproval(owner, otherClient);
    const link = await createClientApprovalLink(owner, clientId);
    expect(link.pending).toBe(2);
    const token = link.url.split("/").pop()!;
    const view = (await getPublicApproval(token))!;
    expect(view.scope).toBe("client");
    expect(view.items.map((i) => i.approvalId).sort()).toEqual([first.approvalId, second.approvalId].sort());

    // Imagem e decisão exigem um pedido do próprio cliente.
    expect(await renderPublicSlide(token, 0)).toBeNull();
    expect(await renderPublicSlide(token, 0, foreign.approvalId)).toBeNull();
    expect((await renderPublicSlide(token, 0, first.approvalId))!.subarray(1, 4).toString()).toBe("PNG");
    await expect(
      decideByLink(token, { approvalId: foreign.approvalId, decision: "approved", name: "Maria" }),
    ).rejects.toThrow(/não encontrada/);

    await decideByLink(token, { approvalId: first.approvalId, decision: "approved", name: "Maria" });
    await decideByLink(token, {
      approvalId: second.approvalId,
      decision: "rejected",
      name: "Maria",
      note: "Trocar a foto da capa.",
    });
    const after = (await getPublicApproval(token))!;
    expect(after.items.map((i) => i.status).sort()).toEqual(["approved", "rejected"]);
    expect((await getContent(owner, first.contentId)).status).toBe("approved");
    expect((await getContent(owner, foreign.contentId)).status).toBe("awaiting_approval");

    // Quem pediu recebe o aviso no sistema.
    const { listInbox } = await import("../../src/server/services/inbox");
    const inbox = await listInbox(owner);
    expect(inbox.items.some((n) => n.kind === "approval.rejected" && n.title.includes("Pedido de ajuste"))).toBe(true);
  });
});

describe("avisos: e-mail e webhooks", () => {
  it("pedido de aprovação avisa quem aprova por e-mail e dispara o webhook assinado", async () => {
    const { owner } = await newOrg();
    const reviewer = await addMember(owner, "reviewer");
    const { id: clientId } = await createClient(owner, { name: "Coli Loterias" });
    // O aprovador só recebe se tiver acesso ao cliente.
    const { updateMember } = await import("../../src/server/services/users");
    await updateMember(owner, reviewer.userId, { role: "reviewer", isActive: true, clientIds: [clientId] });

    await saveSmtp(owner, {
      host: "smtp.hostinger.com",
      port: 465,
      secure: true,
      user: "contato@agencia.com.br",
      from: "Agência <contato@agencia.com.br>",
      password: "senha-do-email",
    });
    expect(isAllowedWebhookUrl("http://exemplo.com")).toBe(false);
    await expect(
      createWebhook(owner, { url: "https://127.0.0.1/hook", events: ["approval.requested"] }),
    ).rejects.toBeInstanceOf(ValidationError);
    const { secret } = await createWebhook(owner, {
      url: "https://hooks.exemplo.com/prisma",
      events: ["approval.requested", "approval.decided"],
    });

    const sent: MailMessage[] = [];
    setMailSender(async (cfg, msg) => {
      expect(cfg).toMatchObject({ host: "smtp.hostinger.com", password: "senha-do-email" });
      sent.push(msg);
    });
    const hooks = fakeFetch([
      { method: "POST", match: /hooks\.exemplo\.com\/prisma/, reply: () => ({ json: { ok: true } }) },
    ]);
    setSocialFetch(hooks.fn);

    await pieceAwaitingApproval(owner, clientId);
    await drain();
    const toReviewer = sent.find((m) => m.to.includes(reviewer.email))!;
    expect(toReviewer.subject).toBe("Para aprovar: Mega da Virada (Coli Loterias)");
    expect(toReviewer.text).toContain("https://prisma.teste.example/conteudos/");
    // Quem pediu não recebe o próprio aviso.
    expect(sent.some((m) => m.to.includes(owner.email))).toBe(false);

    const call = hooks.calls.find(
      (c) => (c.init.headers as Record<string, string>)["X-Prisma-Event"] === "approval.requested",
    )!;
    const headers = call.init.headers as Record<string, string>;
    const body = String(call.init.body);
    const expected = `sha256=${crypto.createHmac("sha256", secret).update(`${headers["X-Prisma-Timestamp"]}.${body}`).digest("hex")}`;
    expect(headers["X-Prisma-Signature"]).toBe(expected);
    expect(JSON.parse(body)).toMatchObject({ event: "approval.requested", data: { clientId } });
  });
});

describe("agenda (ICS)", () => {
  it("endereço privado com as pautas dos clientes que a pessoa acessa", async () => {
    const { owner } = await newOrg();
    const { id: clientId } = await createClient(owner, { name: "Coli Loterias" });
    await setPackage(owner, clientId, { posts: 2, carousels: 0, stories: 0, videos: 0 });
    await proposeEditorialPlan(owner, clientId, { month: currentMonth(), useAi: false });
    const url = await createCalendarFeed(owner);
    const token = url
      .split("/")
      .pop()!
      .replace(/\.ics$/, "");
    const ics = (await calendarFeedIcs(token))!;
    expect(ics).toContain("BEGIN:VCALENDAR");
    expect(ics.match(/BEGIN:VEVENT/g)).toHaveLength(2);
    expect(ics).toContain("SUMMARY:Coli Loterias: Pauta a definir");
    // Gerar de novo invalida o anterior.
    await createCalendarFeed(owner);
    expect(await calendarFeedIcs(token)).toBeNull();
  });
});

describe("vídeo da biblioteca", () => {
  it("sobe no YouTube (envio em sessão) e no TikTok (em partes)", async () => {
    const { owner } = await newOrg();
    const { id: clientId } = await createClient(owner, { name: "Coli Loterias" });
    const mp4 = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from("ftypmp42"), Buffer.alloc(2048, 1)]);
    const video = await uploadMedia(owner, clientId, { filename: "bolao.mp4", data: mp4 }, { kind: "video" });

    await saveAppCredentials(owner, "google", {
      publicId: "123-abc.apps.googleusercontent.com",
      secret: "GOCSPX-segredo",
    });
    await saveAppCredentials(owner, "tiktok", { publicId: "awclientkey", secret: "segredo-tiktok-1234" });
    const g = new URL(await startConnection(owner, clientId, "google"));
    setSocialFetch(
      fakeFetch([
        {
          method: "POST",
          match: /oauth2\.googleapis\.com\/token/,
          reply: () => ({ json: { access_token: "ya29.x", refresh_token: "1//r", expires_in: 3599 } }),
        },
        {
          match: /youtube\/v3\/channels/,
          reply: () => ({ json: { items: [{ id: "UC1", snippet: { title: "Coli" } }] } }),
        },
      ]).fn,
    );
    await finishConnection(owner, "google", { code: "c", state: g.searchParams.get("state") });
    const t = new URL(await startConnection(owner, clientId, "tiktok"));
    setSocialFetch(
      fakeFetch([
        {
          method: "POST",
          match: /oauth\/token\//,
          reply: () => ({ json: { access_token: "tt", refresh_token: "ttr", expires_in: 86400, open_id: "o1" } }),
        },
        {
          match: /user\/info\//,
          reply: () => ({ json: { data: { user: { open_id: "o1", username: "coli" } }, error: { code: "ok" } } }),
        },
        {
          method: "POST",
          match: /creator_info/,
          reply: () => ({ json: { data: { privacy_level_options: ["SELF_ONLY"] }, error: { code: "ok" } } }),
        },
      ]).fn,
    );
    await finishConnection(owner, "tiktok", { code: "c", state: t.searchParams.get("state") });
    const accounts = await listAccounts(owner, clientId);
    const yt = accounts.find((a) => a.network === "youtube")!;
    const tt = accounts.find((a) => a.network === "tiktok")!;

    await expect(
      schedulePublications(owner, {
        mediaAssetId: video.id,
        accountIds: [tt.id],
        when: "now",
        caption: "Bolão",
        tiktokPrivacy: "SELF_ONLY",
      }),
    ).rejects.toThrow(/uso de música/);

    const net = fakeFetch([
      {
        method: "POST",
        match: /upload\/youtube\/v3\/videos\?uploadType=resumable/,
        reply: () => ({ json: {}, headers: { location: "https://www.googleapis.com/upload/session/abc" } }),
      },
      { method: "PUT", match: /upload\/session\/abc/, reply: () => ({ json: { id: "yt-video-1" } }) },
      {
        method: "POST",
        match: /post\/publish\/video\/init\//,
        reply: () => ({
          json: {
            data: { publish_id: "pub-1", upload_url: "https://open-upload.tiktokapis.com/video/?id=1" },
            error: { code: "ok" },
          },
        }),
      },
      { method: "PUT", match: /open-upload\.tiktokapis\.com/, reply: () => ({ status: 201, json: {} }) },
      {
        method: "POST",
        match: /post\/publish\/status\/fetch\//,
        reply: () => ({
          json: { data: { status: "PUBLISH_COMPLETE", publicaly_available_post_id: [7300001] }, error: { code: "ok" } },
        }),
      },
    ]);
    setSocialFetch(net.fn);
    await schedulePublications(owner, {
      mediaAssetId: video.id,
      accountIds: [yt.id, tt.id],
      when: "now",
      title: "Bolão da Mega",
      caption: "Garanta sua cota",
      youtubePrivacy: "unlisted",
      tiktokPrivacy: "SELF_ONLY",
      tiktokConsent: true,
    });
    await drain();
    const pubs = await listPublications(owner, { clientId });
    expect(pubs.map((p) => [p.network, p.status, p.externalUrl]).sort()).toEqual([
      ["tiktok", "published", "https://www.tiktok.com/@coli/video/7300001"],
      ["youtube", "published", "https://www.youtube.com/watch?v=yt-video-1"],
    ]);
    const start = net.calls.find((c) => c.url.href.includes("uploadType=resumable"))!;
    expect(JSON.parse(String(start.init.body))).toMatchObject({
      snippet: { title: "Bolão da Mega", description: "Garanta sua cota" },
      status: { privacyStatus: "unlisted" },
    });
    const init = net.calls.find((c) => c.url.pathname.endsWith("/video/init/"))!;
    expect(bodyOf(init.init)).toMatchObject({
      source_info: { source: "FILE_UPLOAD", video_size: mp4.length, total_chunk_count: 1 },
      post_info: { privacy_level: "SELF_ONLY" },
    });
  });
});

describe("relatório do mês", () => {
  it("conta entregas, publicações com métricas e aprovações; o link do cliente é só do mês e do cliente", async () => {
    const { owner } = await newOrg();
    const { id: clientId } = await createClient(owner, { name: "Coli Loterias" });
    await setPackage(owner, clientId, { posts: 4, carousels: 0, stories: 0, videos: 0 });
    const { contentId, approvalId } = await pieceAwaitingApproval(owner, clientId);
    const { decideApproval } = await import("../../src/server/services/content");
    await decideApproval(owner, approvalId, { decision: "approved", note: "Ok" });
    // Uma publicação já no ar, com métricas lidas da rede.
    const { many: q, systemCtx: sys, withTx: tx } = await import("../../src/server/db");
    const piece = await getContent(owner, contentId);
    await tx(sys("teste"), (t) =>
      q(
        t,
        `INSERT INTO publications (organization_id, client_id, content_item_id, content_version_id, network, account_label, kind, status, scheduled_at, published_at, external_url, metrics)
         VALUES ($1, $2, $3, $4, 'instagram', '@coli', 'image', 'published', now(), now(), 'https://www.instagram.com/p/x/', '{"likes": 40, "comments": 5, "reach": 900}')`,
        [owner.organizationId, clientId, contentId, piece.approvedVersionId],
      ),
    );
    const { monthlyReport, createReportLink, publicReport, publicReportCover } =
      await import("../../src/server/services/reports");
    const month = currentMonth();
    const r = await monthlyReport(owner, clientId, month);
    expect(r).toMatchObject({ clientName: "Coli Loterias", contracted: 4, delivered: 1 });
    expect(r.pieces.map((p) => p.contentId)).toEqual([contentId]);
    expect(r.posts).toHaveLength(1);
    expect(r.totals).toMatchObject({ likes: 40, comments: 5, reach: 900, withMetrics: 1 });
    expect(r.approvals).toMatchObject({ approved: 1, adjustments: 0 });

    const link = await createReportLink(owner, clientId, month);
    const token = link.url.split("/").pop()!;
    expect((await publicReport(token))!.pieces).toHaveLength(1);
    expect((await publicReportCover(token, contentId))!.subarray(1, 4).toString()).toBe("PNG");
    expect(await publicReportCover(token, crypto.randomUUID())).toBeNull();
    expect(await publicReport("token-invalido-para-o-relatorio-123")).toBeNull();

    // Anúncios e leads: na tela da equipe sempre; no link, só quando a pessoa marca.
    await tx(sys("teste"), (t) =>
      q(
        t,
        "INSERT INTO leads (organization_id, client_id, name, source, entry) VALUES ($1, $2, 'Joana Sigilosa', 'direct', 'manual')",
        [owner.organizationId, clientId],
      ),
    );
    expect((await monthlyReport(owner, clientId, month)).leads).toEqual({ received: 1, customers: 0 });
    expect(await publicReport(token)).toMatchObject({ ads: null, leads: null });
    const open = await createReportLink(owner, clientId, month, { sales: true });
    const shared = await publicReport(open.url.split("/").pop()!);
    expect(shared!.leads).toEqual({ received: 1, customers: 0 });
    expect(JSON.stringify(shared)).not.toContain("Joana");

    // Busca e parcerias: a mesma regra. O valor combinado com a pessoa nunca aparece.
    await tx(sys("teste"), async (t) => {
      const [site] = await q<{ id: string }>(
        t,
        `INSERT INTO seo_sites (organization_id, client_id, site_url, data_until)
         VALUES ($1, $2, 'https://coli.exemplo.com/' || gen_random_uuid(), ($3::date + interval '1 month - 1 day')::date) RETURNING id`,
        [owner.organizationId, clientId, `${month}-01`],
      );
      await t.query(
        `INSERT INTO seo_daily (site_id, date, scope, organization_id, client_id, clicks, impressions, position)
         VALUES ($1, $4::date, 'all', $2, $3, 30, 300, 4), ($1, $4::date + 1, 'all', $2, $3, 30, 100, 8), ($1, $4::date, 'ai', $2, $3, 5, 50, NULL),
                ($1, ($4::date - interval '1 month')::date, 'all', $2, $3, 48, 200, 6)`,
        [site!.id, owner.organizationId, clientId, `${month}-01`],
      );
      const [partner] = await q<{ id: string }>(
        t,
        "INSERT INTO partners (organization_id, client_id, kind, name, fee) VALUES ($1, $2, 'press', 'Redação', 7531) RETURNING id",
        [owner.organizationId, clientId],
      );
      await t.query(
        "INSERT INTO partner_deliveries (organization_id, client_id, partner_id, title, url, delivered_on) VALUES ($1, $2, $3, 'Matéria no jornal', 'https://jornal.exemplo.com/a', $4::date)",
        [owner.organizationId, clientId, partner!.id, `${month}-01`],
      );
    });
    const full = await monthlyReport(owner, clientId, month);
    expect(full.seo).toEqual({
      clicks: 60,
      impressions: 400,
      position: 5,
      until: null,
      before: { clicks: 48, impressions: 200 },
    });
    expect(full.partners).toMatchObject([{ name: "Redação", title: "Matéria no jornal" }]);
    expect(await publicReport(token)).toMatchObject({ seo: null, partners: null });
    const growth = await publicReport(
      (await createReportLink(owner, clientId, month, { growth: true })).url.split("/").pop()!,
    );
    expect(growth).toMatchObject({ seo: { clicks: 60 }, partners: [{ title: "Matéria no jornal" }], leads: null });
    expect(JSON.stringify(growth)).not.toContain("7531");

    const other = await newOrg("Outra");
    await expect(monthlyReport(other.owner, clientId, month)).rejects.toThrow();
    await expect(createReportLink(other.owner, clientId, month)).rejects.toThrow();
  });
});
