import { abuseEmail, abusePhone, publicBaseUrl } from "@/lib/abuse-contact";

export const dynamic = "force-dynamic";

// RFC 9116. Third parties who see our scan traffic look here first.
export function GET() {
  const base = publicBaseUrl();
  const expires = new Date(Date.now() + 180 * 24 * 60 * 60 * 1000);
  expires.setUTCHours(0, 0, 0, 0);
  const phone = abusePhone();
  const lines = [
    `Contact: mailto:${abuseEmail()}`,
    ...(phone ? [`Contact: tel:${phone.replace(/[^\d+]/g, "")}`] : []),
    `Expires: ${expires.toISOString()}`,
    "Preferred-Languages: en, nl",
    `Canonical: ${base}/.well-known/security.txt`,
    `Policy: ${base}/abuse`,
  ];
  return new Response(`${lines.join("\n")}\n`, {
    headers: {
      "content-type": "text/plain; charset=utf-8",
      "cache-control": "public, max-age=3600",
    },
  });
}
