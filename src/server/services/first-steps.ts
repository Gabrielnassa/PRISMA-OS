import { one, userCtx, withTx } from "../db";
import type { AuthContext } from "../auth/types";
import { assertCan, can } from "../authz/permissions";
import { providerStatus } from "../ai/gateway";
import type { Step } from "@/lib/steps";
import { getOrganization } from "./organizations";

/**
 * Caminho único de quem está começando: do primeiro cliente à primeira
 * publicação. Cada passo se marca sozinho pelo que já existe; some quando
 * termina ou quando a administração esconde.
 */
export async function firstSteps(auth: AuthContext): Promise<Step[] | null> {
  if (!can(auth.role, "org.manage")) return null;
  if ((await getOrganization(auth)).settings.firstStepsHidden) return null;
  const r = await withTx(userCtx(auth.userId), (tx) =>
    one<{
      client: string | null;
      people: number;
      piece: string | null;
      pending: boolean;
      approved: string | null;
      apps: boolean;
      account: boolean;
      posted: boolean;
    }>(
      tx,
      `SELECT (SELECT id FROM clients WHERE organization_id = $1 AND status <> 'archived' ORDER BY created_at LIMIT 1) AS client,
              (SELECT count(*)::int FROM memberships WHERE organization_id = $1 AND deactivated_at IS NULL) AS people,
              (SELECT id FROM content_items WHERE organization_id = $1 ORDER BY created_at LIMIT 1) AS piece,
              EXISTS (SELECT 1 FROM approvals WHERE organization_id = $1 AND status = 'pending') AS pending,
              (SELECT content_item_id FROM approvals WHERE organization_id = $1 AND status = 'approved' ORDER BY decided_at LIMIT 1) AS approved,
              EXISTS (SELECT 1 FROM integration_apps WHERE organization_id = $1 AND provider IN ('meta', 'tiktok', 'google')) AS apps,
              EXISTS (SELECT 1 FROM social_accounts WHERE organization_id = $1) AS account,
              EXISTS (SELECT 1 FROM publications WHERE organization_id = $1) AS posted`,
      [auth.organizationId],
    ),
  );
  const ai = await providerStatus(auth.organizationId);
  const steps: Step[] = [
    {
      id: "client",
      label: "Cadastre o primeiro cliente",
      done: r.client !== null,
      hint: "Nome, segmento e as cores da marca",
      href: "/clientes",
    },
    {
      id: "piece",
      label: "Crie a primeira peça",
      done: r.piece !== null,
      hint: "Com a IA ou montada à mão",
      href: "/criar",
    },
    {
      id: "approval",
      label: "Aprove a peça",
      done: r.approved !== null,
      hint: r.pending ? "Há uma peça esperando a sua resposta" : "Envie para aprovação; só o que foi aprovado publica",
      href: r.pending || !r.piece ? "/aprovacoes" : `/conteudos/${r.piece}`,
    },
    {
      id: "account",
      label: "Conecte uma rede do cliente",
      done: r.account,
      hint: r.apps
        ? "Na página do cliente, aba Redes"
        : "Antes, salve as chaves do aplicativo da Meta, do Google ou do TikTok",
      href: r.apps && r.client ? `/clientes/${r.client}?aba=redes` : "/integracoes#redes",
    },
    {
      id: "publish",
      label: "Agende a primeira publicação",
      done: r.posted,
      hint: "Na peça aprovada, com o melhor dia e horário",
      href: r.approved ? `/conteudos/${r.approved}` : "/publicacoes",
    },
    {
      id: "ai",
      label: "Conecte uma IA",
      done: ai.configured,
      hint: "Escreve os textos e comenta os resultados. Sem ela, tudo é feito à mão",
      href: "/integracoes",
    },
    {
      id: "team",
      label: "Chame quem trabalha com você",
      done: r.people > 1,
      hint: "Cada pessoa com o próprio acesso",
      href: "/usuarios",
    },
  ];
  return steps.every((s) => s.done) ? null : steps;
}

export async function hideFirstSteps(auth: AuthContext): Promise<void> {
  assertCan(auth.role, "org.manage");
  await withTx(userCtx(auth.userId), (tx) =>
    tx.query(`UPDATE organizations SET settings = settings || '{"firstStepsHidden": true}' WHERE id = $1`, [
      auth.organizationId,
    ]),
  );
}
