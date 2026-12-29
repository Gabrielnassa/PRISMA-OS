import Link from "next/link";
import type { Metadata } from "next";
import { requireAuth } from "@/server/auth/next";
import { Button, EmptyState, Input, PageHeader, SectionTitle, Table, Td, Th } from "@/components/ui";
import { GLOSSARY, GLOSSARY_GROUPS, searchGlossary } from "@/lib/glossary";
import { plural } from "@/lib/text";

export const metadata: Metadata = { title: "Glossário" };

export default async function GlossaryPage({ searchParams }: { searchParams: Promise<{ q?: string }> }) {
  await requireAuth();
  const q = ((await searchParams).q ?? "").slice(0, 100);
  const found = searchGlossary(q);
  return (
    <>
      <PageHeader
        title="Glossário"
        description="Os termos e as contas que o sistema usa. As fórmulas daqui são as mesmas que calculam os Resultados."
      />
      <form action="/glossario" role="search" className="mb-6 flex max-w-md flex-wrap items-center gap-2">
        <Input
          name="q"
          type="search"
          defaultValue={q}
          aria-label="Buscar termo"
          placeholder="Buscar sigla ou assunto"
          className="flex-1"
        />
        <Button type="submit" variant="secondary">
          Buscar
        </Button>
        {q ? (
          <p className="w-full text-sm text-muted" role="status">
            {plural(found.length, "termo", "termos")} de {GLOSSARY.length} ·{" "}
            <Link href="/glossario" className="hover:text-fg hover:underline">
              Ver todos
            </Link>
          </p>
        ) : null}
      </form>
      {found.length === 0 ? <EmptyState title="Nenhum termo com essa busca" /> : null}
      <div className="flex flex-col gap-8">
        {GLOSSARY_GROUPS.map((g) => {
          const terms = found.filter((t) => t.group === g);
          if (!terms.length) return null;
          return (
            <section key={g}>
              <SectionTitle>{g}</SectionTitle>
              <Table>
                <thead>
                  <tr>
                    <Th className="w-28">Termo</Th>
                    <Th>O que é</Th>
                    <Th className="w-44 max-md:hidden">No sistema</Th>
                  </tr>
                </thead>
                <tbody>
                  {terms.map((t) => (
                    <tr key={t.id} id={t.id} className="align-top target:bg-surface">
                      <Td className="align-top font-medium">{t.sigla}</Td>
                      <Td className="align-top">
                        <div className="max-w-3xl">
                          {t.name !== t.sigla ? <span className="font-medium">{t.name}. </span> : null}
                          <span className="text-muted">{t.definition}</span>
                          {t.formula ? <span className="mt-0.5 block text-sm text-fg">Conta: {t.formula}.</span> : null}
                          {t.where ? (
                            <Link
                              href={t.where.href}
                              className="mt-0.5 block text-sm text-muted hover:text-fg hover:underline md:hidden"
                            >
                              {t.where.label}
                            </Link>
                          ) : null}
                        </div>
                      </Td>
                      <Td className="align-top max-md:hidden">
                        {t.where ? (
                          <Link href={t.where.href} className="text-muted hover:text-fg hover:underline">
                            {t.where.label}
                          </Link>
                        ) : null}
                      </Td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            </section>
          );
        })}
      </div>
    </>
  );
}
