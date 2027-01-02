/** Proposta comercial com contrato: o que o cliente lê e aceita. */
export interface ProposalItem {
  description: string;
  amount: number;
  /** Mensal entra na mensalidade; as demais são cobradas uma vez. */
  monthly: boolean;
}

export interface ProposalContent {
  intro: string;
  items: ProposalItem[];
  /** Dia do vencimento da mensalidade. */
  dueDay: number;
  startsOn: string;
  /** Duração em meses; nulo sem prazo para terminar. */
  months: number | null;
  /** Nome, CNPJ ou CPF e endereço de cada parte, como vão no contrato. */
  agency: string;
  client: string;
  terms: string;
}

export type ProposalStatus = "draft" | "sent" | "accepted" | "declined";

export const PROPOSAL_LABELS: Record<ProposalStatus | "expired", string> = {
  draft: "Rascunho",
  sent: "Com o cliente",
  expired: "Venceu sem resposta",
  accepted: "Aceita",
  declined: "Recusada",
};
export const PROPOSAL_TONES: Record<ProposalStatus | "expired", "neutral" | "success" | "warning" | "danger"> = {
  draft: "neutral",
  sent: "warning",
  expired: "danger",
  accepted: "success",
  declined: "danger",
};

/** Enviada e fora da validade aparece como vencida. */
export const proposalState = (
  p: { status: ProposalStatus; validUntil: string },
  today: string,
): ProposalStatus | "expired" => (p.status === "sent" && p.validUntil < today ? "expired" : p.status);

const sum = (items: ProposalItem[]) => Math.round(items.reduce((s, i) => s + i.amount * 100, 0)) / 100;
export const monthlyTotal = (items: ProposalItem[]) => sum(items.filter((i) => i.monthly));
export const onceTotal = (items: ProposalItem[]) => sum(items.filter((i) => !i.monthly));

/** Último dia de um contrato de `months` meses: 15/01 por 3 meses vai até 14/04. */
export function contractEnd(startsOn: string, months: number): string {
  const [y, m, d] = startsOn.split("-").map(Number) as [number, number, number];
  const last = new Date(Date.UTC(y, m + months, 0)).getUTCDate();
  const end = new Date(Date.UTC(y, m - 1 + months, Math.min(d, last)));
  // Num mês mais curto que o dia do começo, o contrato termina no último dia dele.
  if (d <= last) end.setUTCDate(end.getUTCDate() - 1);
  return end.toISOString().slice(0, 10);
}

/** CPF (11) ou CNPJ (14, letras aceitas desde 2026) com os dígitos verificadores certos. */
export function validDocument(raw: string): boolean {
  const v = raw.toUpperCase().replace(/[^0-9A-Z]/g, "");
  if (/^(.)\1+$/.test(v)) return false;
  const value = (c: string) => c.charCodeAt(0) - 48;
  const digit = (part: string, weight: (i: number) => number) => {
    const rest = [...part].reduce((s, c, i) => s + value(c) * weight(i), 0) % 11;
    return rest < 2 ? 0 : 11 - rest;
  };
  const check = (base: number, weight: (len: number) => (i: number) => number) =>
    [base, base + 1].every((len) => digit(v.slice(0, len), weight(len)) === Number(v[len]));
  if (/^\d{11}$/.test(v)) return check(9, (len) => (i) => len + 1 - i);
  if (/^[0-9A-Z]{12}\d{2}$/.test(v)) return check(12, (len) => (i) => ((len - 1 - i) % 8) + 2);
  return false;
}

/** Ponto de partida das cláusulas. É um modelo: cada agência revisa com um advogado. */
export const DEFAULT_TERMS = `1. O que será feito
A agência presta os serviços listados nesta proposta. O que não está na lista é combinado e cobrado à parte, com aprovação por escrito.

2. Pagamento
A mensalidade vence todo mês no dia informado nas condições. Os itens cobrados uma vez vencem no começo do contrato. Atraso gera multa de 2% e juros de 1% ao mês. Com mais de 15 dias de atraso, a agência pode pausar os serviços até o pagamento.

3. Verba de anúncios
O valor investido em anúncios não faz parte da mensalidade. O cliente paga direto às plataformas (Meta, Google, TikTok), com o próprio meio de pagamento.

4. Aprovação das peças
Nada é publicado sem a aprovação do cliente. Cada peça inclui até duas rodadas de ajuste. Atraso na aprovação pode mudar as datas de publicação.

5. O que o cliente fornece
Informações corretas sobre produtos, preços e promoções, fotos, logotipo e acesso às contas. O cliente responde por ter a autorização de quem aparece nas fotos e vídeos que enviar.

6. Resultados
A agência trabalha com método e mostra os números todo mês, mas não garante vendas, seguidores ou posições na busca, que dependem também das plataformas e do mercado.

7. Direitos sobre o material
As peças aprovadas e pagas são do cliente. A agência pode mostrar os trabalhos no próprio portfólio, salvo pedido contrário por escrito.

8. Contas e dados
As contas de redes, anúncios e site são do cliente. A agência usa os acessos e os dados pessoais só para executar o serviço, conforme a Lei Geral de Proteção de Dados (Lei 13.709/2018), e devolve ou apaga o que recebeu quando o contrato terminar.

9. Cancelamento
Qualquer das partes pode encerrar o contrato avisando por escrito com 30 dias de antecedência. Os serviços feitos até o encerramento são pagos.

10. Foro
Fica escolhido o foro da cidade do cliente para resolver o que não for resolvido em conversa.`;
