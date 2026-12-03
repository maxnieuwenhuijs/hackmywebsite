import type { Metadata } from "next";
import { requireAdmin } from "@/lib/authz";
import { devFlag, ignoredDevFlags, type DevFlag } from "@/lib/dev-flags";
import { AdminShell } from "@/components/admin/shell";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Operations | hackmywebsite.ai",
  robots: { index: false, follow: false },
};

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
    <AdminShell
      email={admin.email}
      role={admin.role}
      dev={admin.dev}
      devFlags={SWITCHES.filter((name) => devFlag(name))}
      ignoredFlags={ignoredDevFlags()}
    >
      {children}
    </AdminShell>
  );
}
