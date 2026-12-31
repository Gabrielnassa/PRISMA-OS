import { systemCtx, withTx } from "../src/server/db";
import type { AuthContext } from "../src/server/auth/types";
import { addDays, dateInTimeZone } from "../src/lib/ads/dates";
import {
  addAuthorization,
  addDelivery,
  createPartner,
  movePartner,
  type PartnerInput,
} from "../src/server/services/partners";
import type { PartnerStage } from "../src/lib/partners";

/** Site e parcerias fictícios da demonstração. O site fica marcado como demonstração e nunca é lido do Google. */

const SITE = "https://clinicabemviver.example";
type Row = [
  value: string,
  clicks: number,
  impressions: number,
  position: number,
  before: [number, number, number],
  pages?: Array<[string, number]>,
];

const QUERIES: Row[] = [
  ["clínica bem viver", 214, 268, 1.1, [198, 251, 1.1], [["/", 268]]],
  [
    "clínica médica perto de mim",
    96,
    2140,
    6.8,
    [71, 1880, 8.4],
    [
      ["/", 2010],
      ["/contato", 130],
    ],
  ],
  ["check-up completo preço", 41, 1320, 5.9, [38, 1190, 6.3], [["/check-up", 1290]]],
  ["clínico geral hoje", 58, 610, 2.7, [52, 570, 2.9], [["/clinico-geral", 600]]],
  ["vacina de gripe particular", 49, 520, 2.2, [44, 480, 2.4], [["/vacinas", 520]]],
  ["exame de sangue em jejum", 6, 940, 3.4, [9, 900, 3.2], [["/blog/exame-de-sangue-jejum", 930]]],
  [
    "vacinação de adultos calendário",
    12,
    780,
    8.1,
    [10, 640, 9.6],
    [
      ["/vacinas", 430],
      ["/blog/calendario-de-vacinas", 350],
    ],
  ],
  ["dor de cabeça constante o que fazer", 2, 1460, 24.6, [1, 1210, 28.2], [["/blog/dor-de-cabeca", 1400]]],
  ["médico atende plano de saúde", 3, 690, 18.9, [2, 610, 20.1], [["/convenios", 690]]],
];
const PAGES: Row[] = [
  ["/", 322, 3380, 4.6, [286, 3050, 5.2]],
  ["/vacinas", 71, 1240, 4.9, [66, 1130, 5.4]],
  ["/clinico-geral", 63, 720, 2.9, [58, 690, 3.1]],
  ["/check-up", 47, 1410, 6, [43, 1260, 6.4]],
  ["/blog/exame-de-sangue-jejum", 18, 1190, 5.8, [47, 1240, 4.1]],
  ["/blog/dor-de-cabeca", 9, 1520, 23.8, [6, 1290, 27.5]],
];

export async function seedDemoSeo(o: { organizationId: string; clientId: string }): Promise<void> {
  const until = addDays(dateInTimeZone(new Date(), "America/Sao_Paulo"), -3);
  const rows = (kind: "query" | "page", list: Row[]) =>
    list.map(([value, clicks, impressions, position, before, pages]) => ({
      kind,
      value: kind === "page" ? `${SITE}${value}` : value,
      clicks,
      impressions,
      position,
      prev_clicks: before[0],
      prev_impressions: before[1],
      prev_position: before[2],
      pages: (pages ?? []).map(([path, n]) => ({ url: `${SITE}${path}`, clicks: 0, impressions: n })),
    }));
  // Cresce devagar e cai no fim de semana, como a busca de uma clínica.
  const daily = Array.from({ length: 180 }, (_, i) => {
    const date = addDays(until, -i);
    const weekday = new Date(`${date}T00:00:00Z`).getUTCDay();
    const level = (1 - i * 0.0028) * (weekday === 0 || weekday === 6 ? 0.55 : 1);
    return {
      date,
      clicks: Math.round(23 * level),
      impressions: Math.round(430 * level),
      position: 7.2 + i * 0.012,
      ai: Math.round(38 * level),
    };
  });
  await withTx(systemCtx("seed.seo"), async (tx) => {
    const site = await tx.query<{ id: string }>(
      `INSERT INTO seo_sites (organization_id, client_id, site_url, is_demo, sync_status, last_synced_at, data_until)
       VALUES ($1, $2, $3, true, 'ok', now() - interval '2 hours', $4) RETURNING id`,
      [o.organizationId, o.clientId, `${SITE}/`, until],
    );
    const owner = [site.rows[0]!.id, o.organizationId, o.clientId];
    await tx.query(
      `INSERT INTO seo_daily (site_id, organization_id, client_id, scope, date, clicks, impressions, position)
       SELECT $1::uuid, $2::uuid, $3::uuid, 'all', x.date, x.clicks, x.impressions, x.position
       FROM jsonb_to_recordset($4) AS x(date date, clicks bigint, impressions bigint, position numeric)
       UNION ALL
       SELECT $1::uuid, $2::uuid, $3::uuid, 'ai', x.date, x.ai / 20, x.ai, NULL FROM jsonb_to_recordset($4) AS x(date date, ai bigint)`,
      [...owner, JSON.stringify(daily)],
    );
    await tx.query(
      `INSERT INTO seo_rows (site_id, organization_id, client_id, kind, value, clicks, impressions, position, prev_clicks, prev_impressions, prev_position, pages)
       SELECT $1::uuid, $2::uuid, $3::uuid, x.kind, x.value, x.clicks, x.impressions, x.position, x.prev_clicks, x.prev_impressions, x.prev_position, x.pages
       FROM jsonb_to_recordset($4) AS x(kind text, value text, clicks bigint, impressions bigint, position numeric, prev_clicks bigint, prev_impressions bigint, prev_position numeric, pages jsonb)`,
      [...owner, JSON.stringify([...rows("query", QUERIES), ...rows("page", PAGES)])],
    );
  });
}

export async function seedDemoPartners(auth: AuthContext, clients: Map<string, string>): Promise<void> {
  const today = dateInTimeZone(new Date(), "America/Sao_Paulo");
  const add = async (client: string, stage: PartnerStage, input: PartnerInput) => {
    const { id } = await createPartner(auth, clients.get(client)!, input);
    if (stage !== "contatar") await movePartner(auth, id, stage);
    return id;
  };
  const marina = await add("Clínica Bem Viver", "entregue", {
    kind: "ugc",
    name: "Marina Teste",
    handle: "@marina.exemplo",
    topic: "Rotina e saúde",
    audience: 12_400,
    fee: 600,
  });
  await addAuthorization(auth, marina, {
    subject: "Vídeo da visita à clínica, 40 segundos",
    channels: ["organico", "anuncios"],
    startsOn: addDays(today, -160),
    endsOn: addDays(today, 18),
    proofNote: "Termo assinado, pasta Contratos do Drive",
  });
  await addDelivery(auth, marina, { title: "Vídeo da visita à clínica", url: "", deliveredOn: addDays(today, -158) });
  const rui = await add("Ótica Clara", "entregue", {
    kind: "influencer",
    name: "Rui Teste",
    handle: "@rui.exemplo",
    topic: "Moda masculina",
    audience: 48_000,
    fee: 1800,
  });
  await addAuthorization(auth, rui, {
    subject: "Fotos com a coleção de verão",
    channels: ["organico", "anuncios", "site"],
    startsOn: addDays(today, -95),
    endsOn: addDays(today, -5),
    proofNote: "Contrato enviado por e-mail",
  });
  await add("Clínica Bem Viver", "contatado", {
    kind: "press",
    name: "Redação de saúde",
    handle: "Jornal Exemplo",
    topic: "Saúde",
    nextStep: "Enviar a pauta sobre vacinação de adultos",
    nextStepOn: addDays(today, 2),
  });
  await add("Academia Movimento", "negociando", {
    kind: "influencer",
    name: "Lia Teste",
    handle: "@lia.exemplo",
    topic: "Treino",
    audience: 21_000,
    nextStep: "Responder a contraproposta",
    nextStepOn: addDays(today, -2),
  });
}
