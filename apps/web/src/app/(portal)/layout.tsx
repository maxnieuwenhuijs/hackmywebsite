import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { getSessionUser } from "@/lib/authz";
import { unreadNotificationCount } from "@/lib/notifications";
import { formatUsd } from "@/lib/pricing";
import { availableWalletCents } from "@/lib/assessments";
import { walletForDisplay } from "@/lib/wallet";
import { PortalShell } from "@/components/portal/shell";
import { loginPathFor } from "@/app/login/return-path";

export const dynamic = "force-dynamic";

export default async function PortalLayout({ children }: { children: React.ReactNode }) {
  const user = await getSessionUser();
  // The page that was asked for travels along (src/proxy.ts sets the header), so the
  // visitor lands on it after signing in. loginPathFor accepts a path on our own site only.
  if (!user) redirect(loginPathFor((await headers()).get("x-hmw-path")));
  // Same figure as the wallet page: expired credit is taken off before the balance is shown.
  const [unread, wallet] = await Promise.all([unreadNotificationCount(user.id), walletForDisplay(user.id)]);
  return (
    <PortalShell
      email={user.email || ""}
      name={user.name}
      role={user.role}
      balance={formatUsd(availableWalletCents(wallet))}
      unread={unread}
    >
      {children}
    </PortalShell>
  );
}
