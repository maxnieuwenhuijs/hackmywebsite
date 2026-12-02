import { getSessionUser } from "@/lib/authz";
import { findOwnDomain, publishInfo } from "@/lib/verification";
import { authorizationLetter } from "@/lib/verification-core";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// The statement a signer puts their name to, filled in for one domain of the signed-in
// account. Plain text on purpose: it opens everywhere and prints as it reads.

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await getSessionUser();
  if (!user) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  const domain = await findOwnDomain(user.id, id);
  if (!domain) return Response.json({ error: "Not found" }, { status: 404 });

  const letter = authorizationLetter({
    host: domain.hostname,
    accountEmail: (user.email || "").toLowerCase(),
    reference: publishInfo(domain).value,
    date: new Date(),
  });
  return new Response(letter, {
    headers: {
      "content-type": "text/plain; charset=utf-8",
      "content-disposition": `attachment; filename="authorization-${domain.hostname}.txt"`,
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    },
  });
}
