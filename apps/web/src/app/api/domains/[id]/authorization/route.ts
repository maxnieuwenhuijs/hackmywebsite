import { getSessionUser } from "@/lib/authz";
import { DEMO_READ_ONLY_PATH, isDemoEmail } from "@/lib/demo-account-core";
import { authorizationRecordPdf } from "@/lib/authorization-letter";
import { checkRateLimit } from "@/lib/rate-limit";
import { requestMetaFrom } from "@/lib/request-meta";
import { findOwnDomain } from "@/lib/verification";
import { MAX_DOCUMENT_BYTES } from "@/lib/verification-core";
import { latestManualRecord, submitManualRequest } from "@/lib/verification-manual";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// Upload of a signed authorization (D6). A plain form post from /domains, because a
// server action cannot carry a 10 MB file. It always answers with a redirect back to
// the page, like the server actions do. A GET gives the record of what was uploaded.

const BODY_LIMIT = MAX_DOCUMENT_BYTES + 256 * 1024;

function seeOther(location: string) {
  return new Response(null, { status: 303, headers: { location, "cache-control": "no-store" } });
}

function back(domainId: string | null, key: "error" | "notice", value: string) {
  const query = new URLSearchParams();
  if (domainId) {
    query.set("domain", domainId);
    query.set("method", "manual");
  }
  query.set(key, value);
  return seeOther(`/domains?${query.toString()}`);
}

/** A route handler has no built-in origin check, so a cross-site form post is refused here. */
function sameOrigin(request: Request) {
  const origin = request.headers.get("origin");
  if (origin) {
    const host = (request.headers.get("x-forwarded-host") || request.headers.get("host") || "").split(",")[0].trim().toLowerCase();
    try {
      return new URL(origin).host.toLowerCase() === host;
    } catch {
      return false;
    }
  }
  return request.headers.get("sec-fetch-site") === "same-origin";
}

/** The request body, or null when it is larger than the limit. Nothing beyond the limit is kept in memory. */
async function readBody(request: Request, limit: number): Promise<Uint8Array | null> {
  if (Number(request.headers.get("content-length") || "0") > limit) return null;
  if (!request.body) return new Uint8Array();
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > limit) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

// The record of the newest signed authorization of a domain, for the account that uploaded it: the
// statement that was signed and what we hold on the upload and on our check, as a PDF.
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await getSessionUser();
  if (!user) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  const domain = await findOwnDomain(user.id, id);
  const record = domain ? await latestManualRecord(domain, user) : null;
  if (!domain || !record) return Response.json({ error: "Not found" }, { status: 404 });

  const pdf = authorizationRecordPdf(record);
  return new Response(pdf as unknown as BodyInit, {
    headers: {
      "content-type": "application/pdf",
      "content-length": String(pdf.byteLength),
      "content-disposition": `attachment; filename="authorization-record-${domain.hostname}.pdf"`,
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    },
  });
}

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await getSessionUser();
  if (!user) return seeOther("/login");
  if (!sameOrigin(request)) return new Response("Forbidden", { status: 403 });
  // The shared demo account changes nothing (requireWriter does the same for the forms of the portal).
  if (isDemoEmail(user.email)) return seeOther(DEMO_READ_ONLY_PATH);

  const { id } = await params;
  // Another account's domain and a domain this account removed are both "not in your account".
  const domain = await findOwnDomain(user.id, id);
  if (!domain) return back(null, "error", "domain");
  // Tries, including ones that fail validation. Stored requests have their own caps in the database.
  if (!checkRateLimit({ key: `domain-authorization:${user.id}`, limit: 20, windowMs: 60 * 60 * 1000 }).allowed) return back(domain.id, "error", "rate");

  const contentType = request.headers.get("content-type") || "";
  if (!contentType.toLowerCase().startsWith("multipart/form-data")) return back(domain.id, "error", "upload");
  const body = await readBody(request, BODY_LIMIT);
  if (!body) return back(domain.id, "error", "doc-size");

  let form: FormData;
  try {
    form = await new Response(body as unknown as BodyInit, { headers: { "content-type": contentType } }).formData();
  } catch {
    return back(domain.id, "error", "upload");
  }

  const upload = form.get("document");
  const file = upload instanceof File && upload.size > 0 ? { name: upload.name, bytes: new Uint8Array(await upload.arrayBuffer()) } : null;
  const result = await submitManualRequest({
    domain,
    user,
    fields: {
      name: form.get("signerName"),
      title: form.get("signerTitle"),
      organisation: form.get("organisation"),
      email: form.get("signerEmail"),
      phone: form.get("signerPhone"),
    },
    file,
    confirmed: form.get("confirm") === "on",
    meta: requestMetaFrom(request),
  });
  if (!result.ok) return back(domain.id, "error", result.error);
  return back(domain.id, "notice", "submitted");
}
