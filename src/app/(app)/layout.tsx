import { requireAuth } from "@/server/auth/next";
import { providerStatus } from "@/server/ai/gateway";
import { can, ROLE_LABELS } from "@/server/authz/permissions";
import { Sidebar, type ShellInfo } from "@/components/shell/sidebar";
import { ToastProvider } from "@/components/toast";
import { pendingAdActions } from "@/server/services/ads-actions";
import { overdueCount } from "@/server/services/finance";
import { menuCounts, unreadCount } from "@/server/services/inbox";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const auth = await requireAuth();
  const [provider, unread, counts, adActions, overdue] = await Promise.all([
    providerStatus(auth.organizationId),
    unreadCount(auth),
    menuCounts(auth),
    pendingAdActions(auth),
    overdueCount(auth),
  ]);
  const info: ShellInfo = {
    organizationName: auth.organizationName,
    userName: auth.userName,
    roleLabel: ROLE_LABELS[auth.role],
    isAdmin: can(auth.role, "users.manage"),
    isPrincipal: auth.isPrincipal,
    unread,
    counts: {
      "/aprovacoes": { n: counts.approvals, label: "aguardando aprovação" },
      "/campanhas": { n: adActions, label: adActions === 1 ? "mudança para decidir" : "mudanças para decidir" },
      "/financeiro": { n: overdue, label: overdue === 1 ? "cobrança vencida" : "cobranças vencidas" },
      "/publicacoes": { n: counts.failedPublications, label: "com falha" },
    },
    ai: provider.configured
      ? provider.isDemo
        ? { state: "demo", label: "IA em demonstração", detail: provider.detail }
        : {
            state: "ready",
            label: provider.connected > 1 ? `${provider.connected} IAs conectadas` : `IA conectada · ${provider.model}`,
            detail: provider.detail,
          }
      : { state: "off", label: "IA não conectada", detail: provider.detail },
  };
  return (
    <ToastProvider>
      <div className="min-h-dvh lg:flex">
        <Sidebar info={info} />
        <div className="flex min-w-0 flex-1 flex-col">
          {/* Margem de 28 px; a barra de topo de cada página (PageHeader) fica no alto da coluna. */}
          <main className="w-full flex-1 px-4 pb-16 md:px-7">{children}</main>
        </div>
      </div>
    </ToastProvider>
  );
}
