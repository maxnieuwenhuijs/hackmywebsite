import Link from "next/link";
import { requireAdmin, staffCan } from "@/lib/authz";
import { STAFF_ROLE_LABELS } from "@/lib/staff-roles";
import { Icon } from "@/components/icon";
import { CARD, FlashFromParams, PageHeader } from "@/components/admin/ui";
import { createPoolAction } from "../../actions";
import { PoolForm } from "../pool-form";

export const dynamic = "force-dynamic";

const ERROR: Record<string, string> = {
  cidr: "Enter an IPv4 range in CIDR form, /24 or smaller, starting on its network address. Example: 203.0.113.0/28.",
  fields: "Provider and region are required. Reverse DNS must be a hostname.",
  overlap: "That range overlaps a range that already exists.",
};

export default async function NewPoolPage({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const admin = await requireAdmin();
  // A range is a setting: the Admin role (S3d).
  const allowed = staffCan(admin.role)("egress.pool.create");
  const params = await searchParams;
  return (
    <div>
      <Link className="inline-flex items-center gap-2 text-xs text-slate-500 hover:text-slate-900" href="/admin/egress">
        <Icon name="arrow_back" size={15} />
        Egress
      </Link>
      <div className="mt-3">
        <PageHeader
          eyebrow="Egress"
          title="Add a range."
          lead="Enter the range exactly as the provider assigned it. Leave it reserved until reverse DNS is set and the gateway uses it."
        />
      </div>
      <FlashFromParams params={params} ok={{}} error={ERROR} />
      {allowed ? (
        <PoolForm action={createPoolAction} pool={null} submitLabel="Add the range" />
      ) : (
        <p data-role-note className={`mt-6 ${CARD} p-5 text-sm leading-6 text-slate-700`}>
          You are signed in with the {STAFF_ROLE_LABELS[admin.role]} role. Adding an address range is a setting for the Admin role.
        </p>
      )}
    </div>
  );
}
