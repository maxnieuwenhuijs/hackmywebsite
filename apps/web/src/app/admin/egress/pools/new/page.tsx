import Link from "next/link";
import { requireAdmin, staffCan } from "@/lib/authz";
import { STAFF_ROLE_LABELS } from "@/lib/staff-roles";
import { Icon } from "@/components/icon";
import { codeMessages } from "@/components/admin/i18n";
import { CARD, FlashFromParams, PageHeader } from "@/components/admin/ui";
import { getT } from "@/i18n/server";
import { createPoolAction } from "../../actions";
import { PoolForm } from "../pool-form";

export const dynamic = "force-dynamic";

const ERROR_CODES = ["cidr", "fields", "overlap"] as const;

export default async function NewPoolPage({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const admin = await requireAdmin();
  const t = await getT("admin.pools");
  // A range is a setting: the Admin role (S3d).
  const allowed = staffCan(admin.role)("egress.pool.create");
  const params = await searchParams;
  return (
    <div>
      <Link className="inline-flex items-center gap-2 text-xs text-slate-500 hover:text-slate-900" href="/admin/egress">
        <Icon name="arrow_back" size={15} />
        {t("back")}
      </Link>
      <div className="mt-3">
        <PageHeader eyebrow={t("eyebrow")} title={t("newTitle")} lead={t("newLead")} />
      </div>
      <FlashFromParams params={params} ok={{}} error={codeMessages(t, "error", ERROR_CODES)} />
      {allowed ? (
        <PoolForm action={createPoolAction} pool={null} submitLabel={t("add")} />
      ) : (
        <p data-role-note className={`mt-6 flex items-start gap-2 ${CARD} p-5 text-sm leading-6 text-slate-700`}>
          <Icon name="lock" size={17} className="mt-1 shrink-0 text-slate-400" />
          <span>
            {t("roleNote.signedIn", { role: STAFF_ROLE_LABELS[admin.role] })} {t("roleNote.add")}
          </span>
        </p>
      )}
    </div>
  );
}
