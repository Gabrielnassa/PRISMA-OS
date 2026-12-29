import { TabLinks } from "@/components/ui";

export function LeadTabs({ active }: { active: "leads" | "paginas" }) {
  return (
    <TabLinks
      active={active}
      tabs={[
        { id: "leads", label: "Leads", href: "/leads" },
        { id: "paginas", label: "Páginas de destino", href: "/leads/paginas" },
      ]}
    />
  );
}
