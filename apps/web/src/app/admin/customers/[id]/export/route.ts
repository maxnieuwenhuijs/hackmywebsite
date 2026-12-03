import { exportAccountData, recordExport } from "@/lib/account-deletion";
import { requireAdmin, requireStaffAction } from "@/lib/authz";

export const dynamic = "force-dynamic";

// The customer's data as one JSON file, for a deletion (S3a) or a request for a copy. Staff with the Ops role
// or higher download it; the download is an audit row (account.export) and counts as the export of an open
// deletion, whose checks come after it. Never findings or report content, key material, a delivery code or
// link, or a mail body: see exportAccountData in src/lib/account-deletion.ts.

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const admin = await requireAdmin({ api: true });
  await requireStaffAction(admin, "account.export");
  const { id } = await params;
  const data = await exportAccountData(id);
  if (!data) return Response.json({ error: "Not found" }, { status: 404 });
  const body = JSON.stringify({ ...data, exportedBy: admin.actor }, null, 2);
  await recordExport({ userId: id, actor: admin.actor, body });
  return new Response(body, {
    status: 200,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "content-disposition": `attachment; filename="account-${id}-${new Date().toISOString().slice(0, 10)}.json"`,
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    },
  });
}
