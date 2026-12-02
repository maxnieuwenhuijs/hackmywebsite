import Link from "next/link";
import { notFound } from "next/navigation";
import { requireAdmin } from "@/lib/authz";
import { prisma } from "@/lib/db";
import { Icon } from "@/components/icon";
import { FlashFromParams, PageHeader } from "@/components/admin/ui";
import { updatePoolAction } from "../../actions";
import { PoolForm } from "../pool-form";

export const dynamic = "force-dynamic";

const ERROR: Record<string, string> = {
  fields: "Provider and region are required. Reverse DNS must be a hostname.",
};

export default async function EditPoolPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ error?: string }>;
}) {
  await requireAdmin();
  const { id } = await params;
  const query = await searchParams;
  const pool = await prisma.egressPool.findUnique({
    where: { id },
    select: { id: true, cidr: true, region: true, provider: true, ptr: true, notes: true, status: true },
  });
  if (!pool) notFound();

  return (
    <div>
      <Link className="inline-flex items-center gap-2 text-xs text-slate-500 hover:text-slate-900" href="/admin/egress">
        <Icon name="arrow_back" size={15} />
        Egress
      </Link>
      <div className="mt-3">
        <PageHeader eyebrow="Egress" title={`Edit ${pool.cidr}.`} lead="Provider details, reverse DNS and whether the range is in service. Every change is written to the audit log." />
      </div>
      <FlashFromParams params={query} ok={{}} error={ERROR} />
      <PoolForm action={updatePoolAction} pool={pool} submitLabel="Save changes" />
    </div>
  );
}
