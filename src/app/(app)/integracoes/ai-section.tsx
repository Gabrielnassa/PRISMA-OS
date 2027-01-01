import Link from "next/link";
import type { AuthContext } from "@/server/auth/types";
import { can } from "@/server/authz/permissions";
import { aiMode } from "@/server/ai/connections";
import { listConnectedAis } from "@/server/ai/gateway";
import type { ModelRef } from "@/server/ai/router";
import {
  allowedModels,
  listAiKeys,
  listAiRoutes,
  type AiKeyStatus,
  type AiTaskRoute,
} from "@/server/services/ai-settings";
import { AI_IDS, AI_INFO, aiFullName, aiModelLabel, type AiId } from "@/lib/ai-catalog";
import { Alert, Card, CardHeader, Dot, SectionTitle, Table, Td, Th, formatDateTime } from "@/components/ui";
import { InlineAction } from "@/components/inline-action";
import { AiKeyForm, AiRouteRow, AiTestForm } from "./ai-forms";
import { removeAiKeyAction } from "./actions";

const describe = (ref: ModelRef | undefined) => (ref ? aiFullName(ref.id, ref.model) : "nenhuma conectada");

/** Integrações, seção de IA: as quatro chaves e qual IA faz cada tarefa. */
export async function AiSection({ auth }: { auth: AuthContext }) {
  const canManage = can(auth.role, "integrations.manage");
  const [keys, routes, connected] = await Promise.all([
    canManage ? listAiKeys(auth) : Promise.resolve(null),
    listAiRoutes(auth),
    listConnectedAis(auth.organizationId),
  ]);
  const mode = aiMode().mode;
  return (
    <>
      <SectionTitle
        aside={
          can(auth.role, "skills.run") ? (
            <Link href="/comparar" className="text-accent hover:underline">
              Comparar IAs
            </Link>
          ) : null
        }
      >
        Inteligência artificial
      </SectionTitle>
      {mode === "demo" ? (
        <Alert tone="warning" title="Modo de demonstração">
          Os textos são montados sem IA. As chaves salvas aqui passam a valer sem AI_PROVIDER=demo no servidor.
        </Alert>
      ) : mode === "off" ? (
        <Alert tone="warning" title="IA desligada">
          O servidor está com a IA desligada em AI_PROVIDER. As chaves salvas aqui não são usadas até isso mudar.
        </Alert>
      ) : connected.length === 0 ? (
        <Alert tone="warning" title="Nenhuma IA conectada">
          {canManage
            ? "Uma chave já basta para gerar textos. Com duas, uma cobre a outra quando cai."
            : "A administração conecta as chaves. Até lá, as peças podem ser montadas manualmente."}
        </Alert>
      ) : null}

      {keys ? (
        <div className="mt-3 grid items-start gap-6 lg:grid-cols-2">
          {keys.map((k) => (
            <AiCard key={k.id} k={k} />
          ))}
        </div>
      ) : (
        <ul className="mt-3 space-y-1 text-base">
          {connected.map((c) => (
            <li key={c.id}>
              <Dot tone="success">{describe(c)}</Dot>
            </li>
          ))}
        </ul>
      )}

      <Card className="mt-6">
        <CardHeader
          title="Qual IA faz o quê"
          description="A reserva assume quando a principal está fora do ar, no limite, sem crédito ou com a chave recusada. Recusa por política não passa para a reserva."
        />
        {connected.length === 0 ? (
          <p className="p-4 text-base text-muted">Conecte uma IA para escolher quem faz cada tarefa.</p>
        ) : (
          <>
            <Routes routes={routes} connected={connected} canManage={canManage} />
            {connected.length === 1 ? (
              <p className="p-4 text-base text-muted">
                Só o {connected[0]!.name} está conectado, então ele faz tudo e não há reserva.
              </p>
            ) : null}
          </>
        )}
      </Card>
    </>
  );
}

function AiCard({ k }: { k: AiKeyStatus }) {
  const info = AI_INFO[k.id];
  const saved = k.source === "saved";
  const form = (
    <AiKeyForm
      id={k.id}
      keyHint={saved ? k.keyHint : null}
      model={saved ? (k.savedModel ?? "") : ""}
      serverModel={k.systemModel}
    />
  );
  return (
    <Card>
      <div className="border-b border-line px-4 py-3">
        <h3 className="text-base font-semibold text-fg">
          {info.name} <span className="font-normal text-muted">da {info.company}</span>
        </h3>
        <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-base text-muted">
          <Dot tone={k.confirmed ? "success" : "neutral"}>
            {k.confirmed ? "Conectado" : k.connected ? "Chave salva, ainda sem teste" : "Não conectado"}
          </Dot>
          {k.connected ? <span>{aiModelLabel(k.model)}</span> : null}
          {k.keyHint ? <span className="font-mono text-sm">{k.keyHint}</span> : null}
          {k.updatedAt ? <span className="font-mono text-sm">{formatDateTime(k.updatedAt)}</span> : null}
        </div>
      </div>
      <div className="flex flex-col gap-4 p-4 text-base">
        {k.problem ? (
          <Alert tone="danger" title={k.connected ? "A última chamada falhou" : "Chave ilegível"}>
            {k.problem}
          </Alert>
        ) : null}
        {info.warning ? <Alert tone="warning">{info.warning}</Alert> : null}
        {k.source === "env" ? (
          <p className="text-muted">
            Chave definida no servidor (<code className="font-mono text-sm text-fg">{info.keyEnv}</code>), que tem
            prioridade sobre a salva aqui.
          </p>
        ) : saved ? (
          <details>
            <summary className="cursor-pointer text-accent hover:underline">Trocar chave ou modelo</summary>
            <div className="mt-3">{form}</div>
          </details>
        ) : (
          <details>
            <summary className="cursor-pointer text-accent hover:underline">Conectar o {info.name}</summary>
            <ol className="mt-2 mb-4 list-decimal space-y-1 pl-5 text-muted">
              {info.steps.map((s) => (
                <li key={s}>{s}</li>
              ))}
            </ol>
            <p className="mb-4">
              <a
                href={info.keyPage}
                target="_blank"
                rel="noreferrer"
                className="text-accent underline-offset-4 hover:underline"
              >
                Abrir a página de chaves
              </a>
            </p>
            {form}
          </details>
        )}
        {k.connected || saved ? (
          <div className="flex flex-wrap items-start justify-between gap-3 border-t border-line pt-3">
            {k.connected ? <AiTestForm id={k.id} /> : <span />}
            {saved ? (
              <InlineAction
                action={removeAiKeyAction}
                fields={{ ai: k.id }}
                label="Remover chave"
                tone="danger"
                confirmMessage={`Remover a chave do ${info.name}? As tarefas dele passam para outra IA conectada, se houver.`}
              />
            ) : null}
          </div>
        ) : null}
      </div>
    </Card>
  );
}

function Routes({
  routes,
  connected,
  canManage,
}: {
  routes: AiTaskRoute[];
  connected: Array<ModelRef>;
  canManage: boolean;
}) {
  const defaults = Object.fromEntries(connected.map((c) => [c.id, c.model])) as Partial<Record<AiId, string>>;
  const models = Object.fromEntries(AI_IDS.map((id) => [id, allowedModels(id)])) as Record<AiId, string[]>;
  return (
    <Table>
      <thead>
        <tr>
          <Th>Tarefa</Th>
          <Th>Principal</Th>
          <Th>Reserva</Th>
          {canManage ? <Th>{null}</Th> : null}
        </tr>
      </thead>
      <tbody>
        {routes.map((r) =>
          canManage ? (
            <AiRouteRow
              // Refaz a linha quando a escolha salva muda.
              key={`${r.key}:${JSON.stringify(r.route)}`}
              task={r.key}
              name={r.name}
              primary={r.route?.primary ?? null}
              fallback={r.route?.fallback ?? null}
              connected={defaults}
              models={models}
              auto={{ primary: describe(r.auto[0]), fallback: r.auto[1] ? describe(r.auto[1]) : null }}
              warning={warningOf(r, defaults)}
            />
          ) : (
            <tr key={r.key}>
              <Td>{r.name}</Td>
              <Td>{describe(r.current[0])}</Td>
              <Td className={r.current[1] ? "" : "text-muted"}>
                {r.current[1] ? describe(r.current[1]) : "Sem reserva"}
              </Td>
            </tr>
          ),
        )}
      </tbody>
    </Table>
  );
}

function warningOf(r: AiTaskRoute, connected: Partial<Record<AiId, string>>): string | null {
  const off = [r.route?.primary.id, r.route?.fallback?.id].filter((id) => id !== undefined && !connected[id]);
  if (off.length === 0) return null;
  return `${off.map((id) => AI_INFO[id!].name).join(" e ")} sem chave. Quem atende agora: ${describe(r.current[0])}.`;
}
