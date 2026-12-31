import type { Metadata } from "next";
import Link from "next/link";
import { CopyButton } from "@/components/copy-button";
import { InlineAction } from "@/components/inline-action";
import { Alert, EmptyState, PageHeader, SectionTitle, Table, Td, Th, formatRelative } from "@/components/ui";
import { requireAuth } from "@/server/auth/next";
import { listConnections, mcpUrls } from "@/server/mcp/oauth";
import { publicBase } from "@/server/services/integration-apps";
import { revokeConnectionAction } from "./actions";

export const metadata: Metadata = { title: "Assistentes" };

const META_ADS_MCP = "https://mcp.facebook.com/ads";

function Address({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-y border-line py-2.5">
      <span className="text-sm text-muted">{label}</span>
      <code className="min-w-0 flex-1 font-mono text-sm break-all text-fg">{value}</code>
      <CopyButton text={value} />
    </div>
  );
}

export default async function AssistantsPage() {
  const auth = await requireAuth();
  const [connections, urls] = [await listConnections(auth), mcpUrls()];
  const base = publicBase();
  return (
    <>
      <PageHeader
        eyebrow={<Link href="/integracoes">Integrações</Link>}
        title="Assistentes"
        description="Converse com o Claude sobre os clientes, as peças e as campanhas, com os dados do PRISMA OS. Cada pessoa conecta com o próprio login."
      />
      <div className="flex max-w-3xl flex-col gap-10">
        <section>
          <SectionTitle>Conectar o Claude ao PRISMA OS</SectionTitle>
          {!urls ? (
            <Alert tone="warning" title="Falta o endereço do sistema">
              Defina APP_URL na configuração do servidor.
            </Alert>
          ) : (
            <>
              {base.https && !base.local ? null : (
                <Alert tone="warning" title="Este endereço não funciona no claude.ai">
                  É preciso um domínio com HTTPS. No Claude Code, no mesmo computador, funciona.
                </Alert>
              )}
              <Address label="Endereço do conector" value={urls.resource} />
              <ol className="mt-4 list-decimal space-y-1.5 pl-5 text-base text-fg marker:text-muted">
                <li>No Claude, abra as configurações e entre em Conectores.</li>
                <li>Escolha adicionar um conector personalizado e cole o endereço acima.</li>
                <li>Clique em Conectar. O PRISMA OS pede o seu login e mostra o que será liberado.</li>
                <li>
                  Pergunte, por exemplo: <q>o que está parado esperando aprovação?</q>
                </li>
              </ol>
            </>
          )}
        </section>

        <section>
          <SectionTitle>Suas conexões</SectionTitle>
          {connections.length === 0 ? (
            <EmptyState
              title="Nenhum assistente conectado"
              description="As conexões que você autorizar aparecem aqui."
            />
          ) : (
            <Table>
              <thead>
                <tr>
                  <Th>Aplicativo</Th>
                  <Th>Acesso</Th>
                  <Th>Último uso</Th>
                  <Th>
                    <span className="sr-only">Ações</span>
                  </Th>
                </tr>
              </thead>
              <tbody>
                {connections.map((c) => (
                  <tr key={c.id}>
                    <Td className="font-medium">{c.app}</Td>
                    <Td>{c.scopes.includes("escrever") ? "Consulta e rascunhos" : "Só consulta"}</Td>
                    <Td className="tabular text-muted">
                      {c.lastUsedAt ? formatRelative(c.lastUsedAt) : "Ainda não usou"}
                    </Td>
                    <Td className="text-right">
                      <InlineAction
                        action={revokeConnectionAction}
                        fields={{ id: c.id }}
                        label="Encerrar"
                        pendingText="Encerrando..."
                        tone="danger"
                        confirmMessage={`Encerrar o acesso de ${c.app}? Para voltar a usar, será preciso conectar de novo.`}
                      />
                    </Td>
                  </tr>
                ))}
              </tbody>
            </Table>
          )}
        </section>

        <section>
          <SectionTitle>Conectar o Claude às campanhas da Meta</SectionTitle>
          <p className="mb-3 text-base text-muted">
            A Meta tem o próprio conector, que lê as campanhas direto do Gerenciador de Anúncios. Ele também cria e
            altera campanhas: use só para perguntas e recuse pedidos de alteração.
          </p>
          <Address label="Conector oficial da Meta" value={META_ADS_MCP} />
        </section>
      </div>
    </>
  );
}
