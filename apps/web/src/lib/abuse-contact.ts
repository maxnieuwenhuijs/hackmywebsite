// Public abuse contact, published on /abuse and in /.well-known/security.txt.
// The mailbox must exist and be monitored before production traffic starts
// (docs/ABUSE-RESPONSE.md). Override with ABUSE_EMAIL and ABUSE_PHONE.

export function abuseEmail() {
  return (process.env.ABUSE_EMAIL || "abuse@hackmywebsite.ai").trim();
}

export function abusePhone() {
  const phone = (process.env.ABUSE_PHONE || "").trim();
  return phone || null;
}

export function publicBaseUrl() {
  return (process.env.NEXT_PUBLIC_APP_URL || "https://hackmywebsite.ai").replace(/\/+$/, "");
}

// Reserved documentation ranges (RFC 5737). The local demo egress pool uses one;
// it must never be published as a real scanner address.
const DOCUMENTATION_RANGE = /^(192\.0\.2\.|198\.51\.100\.|203\.0\.113\.)/;

export function isPublishableRange(cidr: string) {
  return !DOCUMENTATION_RANGE.test(cidr.trim());
}
