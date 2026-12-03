import { audit } from "@/lib/audit";
import { requireAdmin } from "@/lib/authz";
import { loadRunDossier } from "../../dossier";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// GET /admin/runs/:id/export: the run dossier as a JSON file, for the reply to a
// provider or a target (docs/ABUSE-RESPONSE.md, step 6). Every export is audited.
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const admin = await requireAdmin({ api: true });
  const { id } = await params;
  const dossier = await loadRunDossier(id);
  if (!dossier) return Response.json({ error: "Not found" }, { status: 404 });
  await audit({
    actor: admin.actor,
    action: "run.export",
    target: `run:${dossier.run.id}`,
    userId: dossier.customer.userId,
    meta: { host: dossier.run.host, hasAuthorization: Boolean(dossier.authorization) },
  });
  return new Response(`${JSON.stringify({ ...dossier, exportedBy: admin.actor }, null, 2)}\n`, {
    headers: {
      "content-type": "application/json; charset=utf-8",
      "content-disposition": `attachment; filename="run-${dossier.run.id}-dossier.json"`,
      "cache-control": "no-store",
    },
  });
}
