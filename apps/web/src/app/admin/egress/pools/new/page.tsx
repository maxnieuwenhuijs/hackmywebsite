import Link from "next/link";
import { requireAdmin } from "@/lib/authz";
import { Icon } from "@/components/icon";
import { FlashFromParams, PageHeader } from "@/components/admin/ui";
import { createPoolAction } from "../../actions";
import { PoolForm } from "../pool-form";

export const dynamic = "force-dynamic";

const ERROR: Record<string, string> = {
  cidr: "Enter an IPv4 range in CIDR form, /24 or smaller, starting on its network address. Example: 203.0.113.0/28.",
  fields: "Provider and region are required. Reverse DNS must be a hostname.",
  overlap: "That range overlaps a range that already exists.",
};

export default async function NewPoolPage({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  await requireAdmin();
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
      <PoolForm action={createPoolAction} pool={null} submitLabel="Add the range" />
    </div>
  );
}
