import { TabLinks } from "@/components/ui";

export function ResultTabs({ active }: { active: "resultados" | "nps" }) {
  return (
    <TabLinks
      active={active}
      tabs={[
        { id: "resultados", label: "Resultados", href: "/resultados" },
        { id: "nps", label: "Pesquisas de NPS", href: "/resultados/nps" },
      ]}
    />
  );
}
