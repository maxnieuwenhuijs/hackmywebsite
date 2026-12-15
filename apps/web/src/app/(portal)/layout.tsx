import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { getSessionUser } from "@/lib/authz";
import { isDemoEmail } from "@/lib/demo-account-core";
import { unreadNotificationCount } from "@/lib/notifications";
import { availableWalletCents } from "@/lib/assessments";
import { walletForDisplay } from "@/lib/wallet";
import { adoptCookieLocale } from "@/lib/user-locale";
import { DemoBanner } from "@/components/portal/demo-banner";
import { PortalShell } from "@/components/portal/shell";
import { SessionWatch } from "@/components/session-watch";
import { loginPathFor } from "@/app/login/return-path";
import { getI18n } from "@/i18n/server";

export const dynamic = "force-dynamic";

export default async function PortalLayout({ children }: { children: React.ReactNode }) {
  const user = await getSessionUser();
  // The page that was asked for travels along (src/proxy.ts sets the header), so the
  // visitor lands on it after signing in. loginPathFor accepts a path on our own site only.
  if (!user) redirect(loginPathFor((await headers()).get("x-hmw-path")));
  // Same figure as the wallet page: expired credit is taken off before the balance is shown.
  // An account that signed in before it had a language takes the one of this browser (the picker's cookie).
  const [unread, wallet] = await Promise.all([unreadNotificationCount(user.id), walletForDisplay(user.id), adoptCookieLocale(user.id)]);
  // Written the way the visitor writes money, like the wallet page: "€ 500,00" in Dutch.
  const { t, f } = await getI18n();
  return (
    <PortalShell
      email={user.email || ""}
      name={user.name}
      role={user.role}
      balance={f.eur(availableWalletCents(wallet))}
      unread={unread}
    >
      <SessionWatch />
      {isDemoEmail(user.email) ? <DemoBanner text={t("demo.banner")} refused={t("demo.refused")} open={t("demo.report.open")} /> : null}
      {children}
    </PortalShell>
  );
}
