import Link from "next/link";
import { safeReturnPath } from "@/app/login/return-path";
import { requireAdmin } from "@/lib/authz";
import { STAFF_ACTIONS, STAFF_ROLE_LABELS, isStaffAction } from "@/lib/staff-roles";
import { BTN_SECONDARY } from "@/lib/ui";
import { Icon } from "@/components/icon";
import { codeLabel } from "@/components/admin/i18n";
import { CARD, HelpLine, PageHeader } from "@/components/admin/ui";
import { getT } from "@/i18n/server";

export const dynamic = "force-dynamic";

// Where a server action sends a member of staff whose role does not allow it (S3d,
// requireStaffAction in src/lib/authz.ts). The action changed nothing and wrote the refusal to
// the audit log (staff.refused). This page only says so, names the role the action needs and
// leads back to the page the staff member came from.

export default async function NotAllowedPage({ searchParams }: { searchParams: Promise<{ action?: string; from?: string }> }) {
  const admin = await requireAdmin();
  const t = await getT("admin.notAllowed");
  const te = await getT("admin.enums");
  const params = await searchParams;
  const action = isStaffAction(params.action) ? params.action : null;
  const needs = action ? STAFF_ACTIONS[action] : null;
  const from = safeReturnPath(params.from);
  const back = from && (from === "/admin" || from.startsWith("/admin/")) ? from : "/admin";

  return (
    <div>
      <PageHeader eyebrow={t("eyebrow")} title={t("title")} />
      <section className={`mt-6 ${CARD} p-5`} data-not-allowed={action ?? ""} data-staff-role-needed={needs ?? ""}>
        <div className="flex items-start gap-3 text-sm leading-6 text-slate-700">
          <Icon name="lock" size={18} className="mt-0.5 shrink-0 text-slate-400" />
          <div>
            <p>{t("signedInAs", { role: STAFF_ROLE_LABELS[admin.role] })}</p>
            {action && needs ? (
              <p>
                {t(needs === "ADMIN" ? "needsOnly" : "needsOrHigher", { action: codeLabel(te, "staffAction", action), role: STAFF_ROLE_LABELS[needs] })}
              </p>
            ) : null}
            <p>{t("nothingChanged")}</p>
          </div>
        </div>
        {/* The way back first, the help after it. */}
        <Link href={back} className={`${BTN_SECONDARY} mt-4 px-3 py-2 text-sm`}>
          <Icon name="arrow_back" size={16} />
          {t("back")}
        </Link>
        <div className="mt-4 space-y-1">
          <HelpLine icon="group">{t("askColleague")}</HelpLine>
          <HelpLine icon="policy">{t("logged")}</HelpLine>
          <HelpLine icon="visibility">{t("readAll")}</HelpLine>
        </div>
      </section>
    </div>
  );
}
