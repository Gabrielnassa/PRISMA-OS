import { addDays, dateInTimeZone } from "../src/lib/ads/dates";
import type { AuthContext } from "../src/server/auth/types";
import { systemCtx, withTx } from "../src/server/db";
import { addCompetitorAd, createCompetitor } from "../src/server/services/competitors";
import { blankProposal, saveProposal, sendProposal } from "../src/server/services/proposals";
import { addCharge, addExpense, changeCharge, getFinanceMonth, saveContract } from "../src/server/services/finance";

/**
 * Financeiro e concorrentes fictícios da demonstração. As datas são contadas a
 * partir de hoje, com sempre uma cobrança vencida, para as capturas de tela
 * saírem iguais em qualquer dia. Nada é lido da Meta.
 */
const day = () => dateInTimeZone(new Date(), "America/Sao_Paulo");

export async function seedDemoFinance(auth: AuthContext, clients: Map<string, string>): Promise<void> {
  const today = day();
  const month = today.slice(0, 7);
  const contracts: Array<[string, string, number]> = [
    ["Clínica Bem Viver", "3200", 10],
    ["Ótica Clara", "1800", 5],
    ["Academia Movimento", "2400", 20],
    ["Coli Loterias", "1500", 15],
  ];
  for (const [client, monthlyFee, dueDay] of contracts)
    await saveContract(auth, clients.get(client)!, { monthlyFee, dueDay, startsOn: today });
  const charge = (client: string, description: string, amount: string, dueOn: string) =>
    addCharge(auth, { clientId: clients.get(client)!, description, amount, dueOn });
  await charge("Ótica Clara", "Ensaio de fotos da coleção", "900", addDays(today, -5));
  await charge("Clínica Bem Viver", "Vídeo institucional", "1400", addDays(today, 2));
  await charge("Academia Movimento", "Cobertura do evento de abertura", "750", today);
  const paid = (await getFinanceMonth(auth, month)).charges.find((c) => c.description.startsWith("Cobertura"))!;
  await changeCharge(auth, paid.id, "pagar", { paidOn: today });
  await addExpense(auth, {
    clientId: clients.get("Clínica Bem Viver")!,
    description: "Editor de vídeo",
    amount: "600",
    month,
    monthly: true,
  });
  await addExpense(auth, { description: "Internet e telefone", amount: "219,90", month, monthly: true });
}

const POSTS = [
  { kind: "REELS", text: "Três sinais de que está na hora de um check-up", days: 3, likes: 412, comments: 38 },
  { kind: "CAROUSEL_ALBUM", text: "Mitos sobre vacinação de adultos", days: 8, likes: 265, comments: 21 },
  { kind: "IMAGE", text: "Novo horário de sábado, das 8h às 13h", days: 12, likes: 97, comments: 6 },
  { kind: "REELS", text: "Como é a primeira consulta, do começo ao fim", days: 19, likes: 530, comments: 44 },
  { kind: "IMAGE", text: "Equipe nova na recepção", days: 26, likes: 143, comments: 12 },
];

export async function seedDemoCompetitors(auth: AuthContext, clients: Map<string, string>): Promise<void> {
  const today = day();
  const clientId = clients.get("Clínica Bem Viver")!;
  const list = [
    { name: "Clínica Exemplo Centro", instagram: "clinica.exemplo.centro", followers: 8420, gain: 310, posts: 5 },
    { name: "Policlínica Teste", instagram: "policlinica.teste", followers: 3150, gain: -40, posts: 2 },
  ];
  for (const c of list) {
    const { id } = await createCompetitor(auth, clientId, { name: c.name, instagram: c.instagram });
    await withTx(systemCtx("seed.competitors"), async (tx) => {
      const owner = [id, auth.organizationId, clientId];
      await tx.query("UPDATE competitors SET followers = $2, synced_at = now() WHERE id = $1", [id, c.followers]);
      await tx.query(
        `INSERT INTO competitor_days (competitor_id, organization_id, client_id, day, followers) VALUES ($1, $2, $3, $4, $5), ($1, $2, $3, $6, $7)`,
        [...owner, addDays(today, -25), c.followers - c.gain, today, c.followers],
      );
      for (const [i, p] of POSTS.slice(0, c.posts).entries())
        await tx.query(
          `INSERT INTO competitor_posts (competitor_id, organization_id, client_id, external_id, kind, excerpt, posted_at, likes, comments)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
          [...owner, `demo-${i}`, p.kind, p.text, `${addDays(today, -p.days)}T15:00:00Z`, p.likes, p.comments],
        );
    });
    if (c.posts === 5)
      await addCompetitorAd(auth, id, {
        offer: "Check-up completo em um dia, com hora marcada",
        seenOn: addDays(today, -4),
      });
  }
}

/** Seguidores por dia dos últimos dois meses, para o relatório mostrar o crescimento. */
export async function seedDemoFollowers(auth: AuthContext, clients: Map<string, string>): Promise<void> {
  const profiles: Array<[string, string, number, number]> = [
    ["instagram", "@clinicabemviver", 4820, 7],
    ["facebook", "Clínica Bem Viver", 2310, 1],
  ];
  await withTx(systemCtx("seed.followers"), async (tx) => {
    for (const [network, label, followers, perDay] of profiles)
      await tx.query(
        `INSERT INTO follower_days (organization_id, client_id, network, external_id, day, label, followers)
         SELECT $1, $2, $3, 'demo', $4::date - n, $5, $6 - n * $7 FROM generate_series(0, 60) n`,
        [auth.organizationId, clients.get("Clínica Bem Viver")!, network, day(), label, followers, perDay],
      );
  });
}

/** Uma proposta com o cliente e um rascunho. */
export async function seedDemoProposals(auth: AuthContext): Promise<void> {
  const create = async (clientName: string, items: Array<[string, string, boolean]>) => {
    const blank = await blankProposal(auth);
    return saveProposal(auth, null, {
      ...blank.content,
      clientName,
      validUntil: blank.validUntil,
      items: items.map(([description, amount, monthly]) => ({ description, amount, monthly })),
    });
  };
  const { id } = await create("Escola Arco-Íris (exemplo)", [
    ["12 posts e 8 stories por mês no Instagram", "1900", true],
    ["Gestão de anúncios na Meta", "900", true],
    ["Ensaio de fotos na escola", "1200", false],
  ]);
  await sendProposal(auth, id);
  await create("Pet Shop Exemplo", [["8 posts por mês", "1100", true]]);
}
