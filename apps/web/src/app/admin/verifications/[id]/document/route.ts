import { audit } from "@/lib/audit";
import { requireAdmin } from "@/lib/authz";
import { prisma } from "@/lib/db";
import { requestMetaFrom } from "@/lib/request-meta";
import { manualEvidence, readAuthorizationDocument } from "@/lib/verification-manual";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// The signed authorization a customer uploaded, for staff only. Sent as a download
// with its detected type and nosniff, never rendered by this origin. Every download is audited.

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const admin = await requireAdmin({ api: true });
  const { id } = await params;
  const row = await prisma.domainVerification.findFirst({ where: { id, method: "manual" }, include: { domain: { select: { id: true, hostname: true, userId: true } } } });
  const evidence = row ? manualEvidence(row) : null;
  const document = row ? await readAuthorizationDocument(row) : null;
  if (!row || !evidence || !document) return Response.json({ error: "Not found" }, { status: 404 });

  const meta = requestMetaFrom(request);
  await audit({
    actor: admin.actor,
    action: "domain.authorization.download",
    target: `domain:${row.domain.id}`,
    userId: row.domain.userId,
    ip: meta.ip,
    userAgent: meta.userAgent,
    meta: { hostname: row.domain.hostname, requestId: row.id, documentSha256: evidence.document.sha256 },
  });
  return new Response(document.bytes as unknown as BodyInit, {
    headers: {
      "content-type": document.contentType,
      "content-length": String(document.bytes.length),
      "content-disposition": `attachment; filename="${document.fileName.replace(/"/g, "")}"`,
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'; sandbox",
    },
  });
}
