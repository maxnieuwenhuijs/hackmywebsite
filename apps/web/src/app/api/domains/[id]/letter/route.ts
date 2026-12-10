import { getSessionUser } from "@/lib/authz";
import { authorizationLetterPdf } from "@/lib/authorization-letter";
import { findOwnDomain, publishInfo } from "@/lib/verification";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// The statement a signer puts their name to, filled in for one domain of the signed-in
// account: a PDF to print and sign, with the whole text and a checksum of it on every page
// (src/lib/authorization-letter.ts).

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await getSessionUser();
  if (!user) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  const domain = await findOwnDomain(user.id, id);
  if (!domain) return Response.json({ error: "Not found" }, { status: 404 });

  const pdf = authorizationLetterPdf({
    host: domain.hostname,
    accountEmail: (user.email || "").toLowerCase(),
    reference: publishInfo(domain).value,
    date: new Date(),
  });
  return new Response(pdf as unknown as BodyInit, {
    headers: {
      "content-type": "application/pdf",
      "content-length": String(pdf.byteLength),
      "content-disposition": `attachment; filename="authorization-${domain.hostname}.pdf"`,
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    },
  });
}
