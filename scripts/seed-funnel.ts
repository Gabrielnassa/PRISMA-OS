/**
 * Parte do seed de demonstração (scripts/seed-demo.ts): leads, páginas de
 * destino, números do mês e NPS de três clientes. Grava direto nas tabelas do
 * funil, sem passar pelos serviços, para não criar auditoria, avisos nem
 * webhooks e não mudar o que as outras telas mostram. Contatos inventados, em
 * exemplo.com; os links criados aqui não têm endereço conhecido.
 */
import { one, systemCtx, withTx, type Queryable } from "../src/server/db";
import { randomToken, sha256 } from "../src/server/crypto/secrets";
import { shiftMonth } from "../src/server/services/editorial";
import type { LeadSource } from "../src/lib/leads/sources";
import type { LeadStage } from "../src/lib/leads/stages";

interface Org {
  organizationId: string;
  ownerId: string;
  editorId: string;
  month: string;
}

const NAMES = [
  "Adriana Prado",
  "Bernardo Luz",
  "Camila Teles",
  "Diego Farias",
  "Elisa Monteiro",
  "Fábio Quintela",
  "Giovana Reis",
  "Heitor Sales",
  "Isabela Couto",
  "João Vidal",
  "Karina Lopes",
  "Leandro Brito",
  "Marina Serra",
  "Nelson Aguiar",
  "Olívia Campos",
  "Paulo Neri",
  "Quésia Ramos",
  "Rafael Dantas",
  "Sofia Melo",
  "Tiago Barros",
  "Úrsula Pinto",
  "Vicente Moura",
  "Wanda Freire",
  "Yuri Matos",
];
const SOURCES: LeadSource[] = ["meta_ads", "google_ads", "meta_ads", "referral", "social", "seo", "meta_ads", "email"];
const UTM: Partial<Record<LeadSource, [string, string, string]>> = {
  meta_ads: ["facebook", "cpc", "verao"],
  google_ads: ["google", "cpc", "busca-marca"],
  social: ["instagram", "social", "bio"],
  email: ["newsletter", "email", "novidades"],
};
// Etapa alcançada por cada lead, em rodízio: funil que afina.
const STAGES: LeadStage[] = ["lead", "mql", "perdido", "sql", "cliente", "lead", "mql", "lead", "cliente", "sql"];

async function insertLeads(
  tx: Queryable,
  org: Org,
  clientId: string,
  count: number,
  landing: { id: string; ctas: [string, string] } | null,
  ticket: number,
  /** Começa em outro ponto da lista, para os clientes não repetirem as mesmas pessoas. */
  offset: number,
) {
  for (let i = 0; i < count; i++) {
    const name = NAMES[(i * 5 + offset) % NAMES.length]!;
    const source = SOURCES[i % SOURCES.length]!;
    const stage = STAGES[i % STAGES.length]!;
    const received = 2 + i * 5;
    // Dias atrás em que chegou a cada etapa (nunca antes do recebimento nem no futuro).
    const at = (after: number) => Math.max(0.2, received - after);
    const reached = stage === "perdido" ? 1 : { lead: 0, mql: 1, sql: 2, cliente: 3 }[stage];
    const days = {
      mql: reached >= 1 ? at(1.5) : null,
      sql: reached >= 2 ? at(4) : null,
      customer: reached >= 3 ? at(9) : null,
      lost: stage === "perdido" ? at(6) : null,
    };
    const [utmSource, utmMedium, utmCampaign] = UTM[source] ?? ["", "", ""];
    const form = landing !== null && UTM[source] !== undefined && received < 60;
    const last = days.lost ?? days.customer ?? days.sql ?? days.mql ?? received;
    const lead = await one<{ id: string }>(
      tx,
      `INSERT INTO leads (organization_id, client_id, name, email, phone, source, entry, utm_source, utm_medium, utm_campaign, campaign,
                          landing_page_id, cta_text, stage, value, lost_reason, owner_id, consent_text, consent_at, received_at,
                          mql_at, sql_at, customer_at, lost_at, stage_changed_at, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $10, $11, $12, $13, $14, $15, $16, $17::text,
               CASE WHEN $17::text <> '' THEN now() - make_interval(hours => $18) END, now() - make_interval(hours => $18),
               now() - make_interval(hours => $19), now() - make_interval(hours => $20), now() - make_interval(hours => $21),
               now() - make_interval(hours => $22), now() - make_interval(hours => $23), $24)
       RETURNING id`,
      [
        org.organizationId,
        clientId,
        name,
        `${name.split(" ")[0]!.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase()}.${offset + i}@exemplo.com`,
        `55119000${String(10_000 + i).slice(1)}0`,
        source,
        form ? "form" : "manual",
        utmSource,
        utmMedium,
        utmCampaign,
        form ? landing.id : null,
        form ? landing.ctas[received > 30 ? 0 : 1] : "",
        stage,
        stage === "cliente" || stage === "sql" ? ticket + (i % 3) * 50 : null,
        stage === "perdido" ? "Achou caro" : "",
        i % 3 === 0 ? null : i % 3 === 1 ? org.editorId : org.ownerId,
        form ? "Aceito receber contato sobre este pedido." : "",
        ...[received, days.mql, days.sql, days.customer, days.lost, last].map((d) =>
          d === null ? null : Math.round(d * 24),
        ),
        form ? null : org.ownerId,
      ],
    );
    const steps: Array<[string, LeadStage | null, LeadStage, number]> = [["created", null, "lead", received]];
    if (days.mql !== null) steps.push(["stage", "lead", "mql", days.mql]);
    if (days.sql !== null) steps.push(["stage", "mql", "sql", days.sql]);
    if (days.customer !== null) steps.push(["stage", "sql", "cliente", days.customer]);
    if (days.lost !== null) steps.push(["stage", "mql", "perdido", days.lost]);
    for (const [kind, from, to, ago] of steps)
      await tx.query(
        `INSERT INTO lead_events (organization_id, client_id, lead_id, kind, from_stage, to_stage, actor_id, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, now() - make_interval(hours => $8))`,
        [
          org.organizationId,
          clientId,
          lead.id,
          kind,
          from,
          to,
          kind === "created" && form ? null : org.editorId,
          Math.round(ago * 24),
        ],
      );
  }
}

async function insertPage(
  tx: Queryable,
  org: Org,
  clientId: string,
  p: { name: string; url: string; goal: string; ctas: [string, string]; visits: number },
) {
  const { id } = await one<{ id: string }>(
    tx,
    `INSERT INTO landing_pages (organization_id, client_id, name, url, goal, cta_text, consent_text, token_hash, created_by, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, 'Aceito receber contato sobre este pedido.', $7, $8, now() - interval '60 days') RETURNING id`,
    [org.organizationId, clientId, p.name, p.url, p.goal, p.ctas[1], sha256(randomToken(24)), org.ownerId],
  );
  // Primeiro mês com um texto de botão, segundo com outro.
  for (let d = 0; d < 60; d++)
    await tx.query(
      `INSERT INTO landing_page_visits (landing_page_id, organization_id, client_id, day, cta_text, visits)
       VALUES ($1, $2, $3, (now() AT TIME ZONE 'America/Sao_Paulo')::date - $4::int, $5, $6)`,
      [id, org.organizationId, clientId, d, p.ctas[d > 30 ? 0 : 1], Math.max(1, p.visits + ((d * 7) % 5) - 2)],
    );
  return { id, ctas: p.ctas };
}

const COLUMNS = [
  "ad_spend",
  "ad_revenue",
  "revenue",
  "gross_margin_pct",
  "team_cost",
  "tools_cost",
  "agency_fee",
  "sales_cost",
  "new_customers",
  "active_customers_start",
  "cancelled_customers",
  "mrr",
] as const;
type Numbers = Partial<Record<(typeof COLUMNS)[number], number>>;

async function insertMonths(tx: Queryable, org: Org, clientId: string, rows: Numbers[]) {
  for (const [i, r] of rows.entries())
    await tx.query(
      `INSERT INTO client_monthly_results (client_id, organization_id, month, updated_by, ${COLUMNS.join(", ")})
       VALUES ($1, $2, $3, $4, ${COLUMNS.map((_, c) => `$${c + 5}`).join(", ")})`,
      [
        clientId,
        org.organizationId,
        `${shiftMonth(org.month, i - rows.length + 1)}-01`,
        org.ownerId,
        ...COLUMNS.map((c) => r[c] ?? null),
      ],
    );
}

async function insertNps(tx: Queryable, org: Org, clientId: string, title: string, answers: Array<[number, string?]>) {
  const { id } = await one<{ id: string }>(
    tx,
    `INSERT INTO nps_surveys (organization_id, client_id, title, kind, token_hash, expires_at, created_by, created_at)
     VALUES ($1, $2, $3, 'collective', $4, now() + interval '30 days', $5, now() - interval '50 days') RETURNING id`,
    [org.organizationId, clientId, title, sha256(randomToken(24)), org.ownerId],
  );
  for (const [i, [score, comment]] of answers.entries())
    await tx.query(
      `INSERT INTO nps_responses (organization_id, client_id, survey_id, score, comment, respondent, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, now() - make_interval(days => $7))`,
      [org.organizationId, clientId, id, score, comment ?? "", `demo-${i}`, i * 4],
    );
}

export async function seedFunnel(org: Org, clients: ReadonlyMap<string, string>): Promise<void> {
  const id = (name: string) => clients.get(name)!;
  await withTx(systemCtx("seed.funnel"), async (tx) => {
    // Academia: assinatura, tudo preenchido, LTV e churn fazem sentido.
    const gym = id("Academia Movimento");
    const gymPage = await insertPage(tx, org, gym, {
      name: "Aula experimental",
      url: "https://academia.exemplo.com/aula-experimental",
      goal: "Agendar aula experimental",
      ctas: ["Saiba mais", "Agendar minha aula"],
      visits: 9,
    });
    await insertLeads(tx, org, gym, 24, gymPage, 129, 0);
    await insertMonths(
      tx,
      org,
      gym,
      Array.from({ length: 6 }, (_, i) => {
        const start = 210 + i * 8;
        const added = 16 + (i % 3) * 2;
        const cancelled = 10 - (i % 2);
        return {
          ad_spend: 1_800 + i * 100,
          ad_revenue: 5_200 + i * 520,
          revenue: 29_000 + i * 1_300,
          gross_margin_pct: 55,
          team_cost: 2_500,
          tools_cost: 390,
          agency_fee: 2_200,
          sales_cost: 1_600,
          new_customers: added,
          active_customers_start: start,
          cancelled_customers: cancelled,
          mrr: (start + added - cancelled) * 129,
        };
      }),
    );
    await insertNps(tx, org, gym, "Alunos do semestre", [
      [10, "Professores atenciosos."],
      [9],
      [6, "Falta ar-condicionado na sala de bike."],
      [10],
      [8, "Gosto do horário da manhã."],
      [9],
      [7],
      [3, "Cobraram a taxa duas vezes."],
      [10],
      [9],
    ]);

    // Clínica: sem receita recorrente; ROI, ROAS e CAC preenchidos.
    const clinic = id("Clínica Bem Viver");
    const clinicPage = await insertPage(tx, org, clinic, {
      name: "Check-up anual",
      url: "https://clinica.exemplo.com/check-up",
      goal: "Pedido de agendamento",
      ctas: ["Agendar", "Quero marcar meu check-up"],
      visits: 6,
    });
    await insertLeads(tx, org, clinic, 14, clinicPage, 380, 7);
    await insertMonths(
      tx,
      org,
      clinic,
      Array.from({ length: 5 }, (_, i) => ({
        ad_spend: 2_400,
        ad_revenue: 6_100 - i * 350,
        revenue: 21_000 - i * 700,
        gross_margin_pct: 42,
        team_cost: 1_200,
        tools_cost: 240,
        agency_fee: 2_500,
        sales_cost: 0,
        new_customers: 12 - i,
      })),
    );

    // Studio: só parte dos números, para a tela mostrar o que falta.
    const studio = id("Studio Arco");
    await insertLeads(tx, org, studio, 6, null, 8_500, 16);
    await insertMonths(tx, org, studio, [{ ad_spend: 600, revenue: 18_000 }, { ad_spend: 650 }]);
  });
}
