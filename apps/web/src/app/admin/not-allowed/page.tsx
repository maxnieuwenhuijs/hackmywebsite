import Link from "next/link";
import { safeReturnPath } from "@/app/login/return-path";
import { requireAdmin } from "@/lib/authz";
import { STAFF_ACTIONS, STAFF_ACTION_LABELS, STAFF_ROLE_LABELS, isStaffAction } from "@/lib/staff-roles";
import { BTN_SECONDARY } from "@/lib/ui";
import { Icon } from "@/components/icon";
import { CARD, PageHeader } from "@/components/admin/ui";

export const dynamic = "force-dynamic";

// Where a server action sends a member of staff whose role does not allow it (S3d,
// requireStaffAction in src/lib/authz.ts). The action changed nothing and wrote the refusal to
// the audit log (staff.refused). This page only says so, names the role the action needs and
// leads back to the page the staff member came from.

export default async function NotAllowedPage({ searchParams }: { searchParams: Promise<{ action?: string; from?: string }> }) {
  const admin = await requireAdmin();
  const params = await searchParams;
  const action = isStaffAction(params.action) ? params.action : null;
  const needs = action ? STAFF_ACTIONS[action] : null;
  const from = safeReturnPath(params.from);
  const back = from && (from === "/admin" || from.startsWith("/admin/")) ? from : "/admin";

  return (
    <div>
      <PageHeader eyebrow="Not allowed" title="Your role does not allow this." />
      <section className={`mt-6 ${CARD} p-5`} data-not-allowed={action ?? ""} data-staff-role-needed={needs ?? ""}>
        <p className="text-sm leading-6 text-slate-700">
          You are signed in with the {STAFF_ROLE_LABELS[admin.role]} role.
          {action && needs ? ` ${STAFF_ACTION_LABELS[action]} needs the ${STAFF_ROLE_LABELS[needs]} role${needs === "ADMIN" ? "" : " or higher"}.` : ""} Nothing was
          changed.
        </p>
        <p className="mt-2 text-xs leading-5 text-slate-500">
          Ask a colleague who has that role. The refusal is written to the audit log under your address. Every role can read every page of the console.
        </p>
        <Link href={back} className={`${BTN_SECONDARY} mt-4 px-3 py-2 text-sm`}>
          <Icon name="arrow_back" size={16} />
          Back to the page
        </Link>
      </section>
    </div>
  );
}
