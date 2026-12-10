import type { Metadata } from "next";
import { requireAdmin } from "@/lib/authz";
import { devFlag, ignoredDevFlags, type DevFlag } from "@/lib/dev-flags";
import { AdminShell } from "@/components/admin/shell";
import { SessionWatch } from "@/components/session-watch";
import { ClientMessages } from "@/i18n/client-messages";
import { getT } from "@/i18n/server";

export const dynamic = "force-dynamic";

/** The admin namespaces the client components of the console read (messages/*.json, English and Dutch). */
const CLIENT_NAMESPACES = ["admin.common", "admin.shell", "admin.error", "admin.tools", "admin.deadline", "admin.workerForms", "admin.calculator"];

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT("admin.shell");
  return {
    title: t("metaTitle"),
    robots: { index: false, follow: false },
  };
}

const SWITCHES: DevFlag[] = [
  "ALLOW_DEV_LOGIN",
  "ALLOW_DEV_ADMIN",
  "ALLOW_DEV_PAYMENTS",
  "ALLOW_DEV_EMAIL",
  "ALLOW_DEV_VERIFICATION",
  "DEMO_MODE",
];

export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  // The shell is only decoration. Every page below calls requireAdmin() itself,
  // because a page can be requested without this layout.
  const admin = await requireAdmin();
  return (
    <ClientMessages namespaces={CLIENT_NAMESPACES}>
      <AdminShell
        email={admin.email}
        role={admin.role}
        dev={admin.dev}
        devFlags={SWITCHES.filter((name) => devFlag(name))}
        ignoredFlags={ignoredDevFlags()}
      >
        {/* The local dev admin has no session that could end. */}
        {admin.dev ? null : <SessionWatch />}
        {children}
      </AdminShell>
    </ClientMessages>
  );
}
