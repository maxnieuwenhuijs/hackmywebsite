// What the customer reads after an action on /domains. Keys are the codes the
// actions put in the URL (?error=..., ?notice=...). Never a code, token or address.

export const ERROR_MESSAGES: Record<string, string> = {
  // adding a domain
  empty: "Enter a domain name, for example example.com.",
  invalid: "That is not a valid domain name. Enter it like example.com.",
  port: "Enter the domain without a port. Assessments use HTTPS on the standard port.",
  ip: "IP addresses are not accepted. Enter a domain name.",
  "single-label": "Enter a full domain name, for example example.com.",
  local: "Local and internal names are not accepted. Enter a public domain.",
  suffix: "That is a public suffix that many sites share, not a domain of your own. Enter your own domain.",
  government: "Government and military domains are not accepted.",
  "too-long": "That hostname is too long.",
  private: "This host points at a private or reserved address. Only sites on a public address can be verified and tested. Point the domain and its www form at a public address, then try again.",
  limit: "This account has reached the maximum of 50 domains. Remove a domain you no longer need to make room.",
  "limit-rows": "This account has added and removed too many domains. Contact support and we will make room.",

  // removing a domain
  "in-use": "This domain has an assessment that is queued, running or waiting. Cancel it or wait until it has finished, then remove the domain.",

  // every method
  domain: "That domain is not in your account.",
  method: "That verification method is not available.",
  host: "This hostname is no longer accepted. Contact support if you think this is wrong.",
  rate: "Too many attempts in a short time. Wait a few minutes and try again.",
  lookup: "We could not look this up in the DNS right now. Nothing was decided. Try again in a minute.",
  "no-address": "This host has no address in the DNS, so there is no site to check. Use the DNS record or a role mailbox instead.",
  "https-refused":
    "We could not connect to the site over HTTPS, on the domain or on its www form. The file and the meta tag need a site that answers on HTTPS with a valid certificate. If the site has no HTTPS, use the DNS record.",
  "https-timeout":
    "The site did not answer over HTTPS in time, on the domain or on its www form. If the site has no HTTPS, or a firewall keeps our request out, use the DNS record.",
  // Stored with older checks, from before the two messages above existed.
  unreachable: "We could not reach the site over HTTPS. If the site has no HTTPS, use the DNS record.",
  tls: "The HTTPS certificate of the site was not accepted, so we could not check it. Fix the certificate or use the DNS record.",
  // Another host, another port or a login in the address: every redirect target that is not the site itself.
  redirect: "The site redirects to an address we do not follow. We only follow redirects to the same host or its www form, over HTTPS on the standard port.",
  "redirect-insecure": "The site redirects to an address without HTTPS. We only follow redirects that stay on HTTPS.",
  "redirect-many": "The site redirects more than three times in a row. We stop there.",
  "redirect-bad": "The site answered with a redirect that names no address we can read.",
  server: "The site answered with a server error. Nothing was decided. Try again in a minute.",

  // DNS, file, meta
  "dns-missing": "We found no TXT record at that name yet. DNS changes can take a while. The value stays the same, so you can check again later.",
  "dns-mismatch": "There is a TXT record at that name, but not with your value. Copy the value exactly as shown.",
  "file-blocked": "The site refused our request for the file. A firewall or bot protection is probably turning us away. Let our request through, or use the DNS record.",
  "file-missing": "The site answered that there is no file at that address. It must be served over HTTPS with status 200.",
  "file-status": "The site did not answer our request for the file with status 200.",
  "file-mismatch": "We found the file, but your value is not in it on a line of its own.",
  "meta-blocked": "The site refused our request for the home page. A firewall or bot protection is probably turning us away. Let our request through, or use the DNS record.",
  "meta-status": "The home page did not answer with status 200.",
  "meta-missing": "We found no hackmywebsite-verification meta tag in the head of the home page.",
  "meta-mismatch": "We found the meta tag, but its content is not your value.",

  // role mailbox
  "mailbox-invalid": "Enter one mailbox address, for example security@ followed by your domain.",
  "mailbox-role": "The code can only go to a role mailbox: admin, administrator, hostmaster, postmaster, webmaster, security or abuse.",
  "mailbox-host": "The mailbox must be at exactly this domain.",
  "mailbox-suppressed": "We cannot mail that mailbox: an earlier message to it bounced or was reported as unwanted. Choose another role mailbox or another method.",
  "mailbox-provider":
    "The role mailbox is not available for this domain. It belongs to a mail provider, where a mailbox such as admin@ can be anybody's. Use a DNS record, a file on the site, a meta tag or a signed authorization.",
  busy: "This domain was being changed at the same moment, so no code was sent. Try again.",
  // An owner's own allowance (S4).
  "send-cap": "You requested several codes for this domain in the last hour. Wait before requesting another one.",
  // The allowance that every account without a valid verification of the host shares (S4).
  "host-cap": "Too many codes were requested for this domain. Try again later.",
  "code-format": "Enter the eight digits from the mail.",
  "no-code": "There is no open code for this domain. Request a new one.",
  "code-expired": "That code has expired. Request a new one.",
  "code-wrong": "That code is not correct.",
  "code-locked": "Too many wrong codes. That code is locked. Request a new one.",
  // Paused or switched off for the host (S4). The tab itself says until when and what to use instead.
  "code-wrong-paused": "That code is not correct. Too many wrong codes were entered for this domain, so mailbox codes are paused.",
  "mailbox-paused": "No code was sent: mailbox codes for this domain are paused.",
  "code-paused": "That code was not checked: mailbox codes for this domain are paused.",
  "mailbox-off": "No code was sent: mailbox codes are switched off for this domain.",
  "code-off": "That code was not checked: mailbox codes are switched off for this domain.",
  "mailbox-owner": "Only a verified owner of this domain, or our staff, can switch mailbox codes off or on.",
  "mailbox-staff-off": "Our staff switched mailbox codes off for this domain. Contact support to switch them on again.",

  // signed authorization
  open: "A signed authorization for this domain is already waiting for review.",
  cap: "Several documents were uploaded for this domain today. Try again tomorrow.",
  confirm: "Tick the box to confirm that the signer may authorize testing.",
  "doc-missing": "Choose the signed document to upload.",
  "doc-size": "The document is larger than 10 MB.",
  "doc-type": "Upload the signed document as a PDF, PNG or JPG file.",
  "signer-name": "Enter the full name of the signer.",
  "signer-title": "Enter the job title of the signer.",
  "signer-organisation": "Enter the organisation the signer signs for.",
  "signer-email": "Enter one business email address of the signer.",
  "signer-phone": "Enter a phone number of the signer, digits with an optional + in front.",
  upload: "The upload could not be read. Try again.",
  origin: "That request did not come from this site.",
};

type T = (key: string, values?: Record<string, string | number>) => string;

/** With a translator scoped to portal.domains, the text comes from messages/<locale>.json (same keys as here). */
export function errorMessage(code: string | undefined, t?: T): string | null {
  if (!code) return null;
  if (t) return Object.hasOwn(ERROR_MESSAGES, code) ? t(`errors.${code}`) : t("errors.generic");
  return ERROR_MESSAGES[code] ?? "That did not work. Try again.";
}

export const NOTICE_MESSAGES: Record<string, string> = {
  added: "Domain added. Choose how you want to prove control.",
  exists: "This domain is already in your account.",
  verified: "Domain verified. You can select it in a new assessment.",
  "verified-resumed": "Domain verified. Every assessment that waited for this proof is back in the queue, in its old place.",
  sent: "The code is on its way. It expires after 15 minutes.",
  queued: "The code is queued, but our mail provider did not accept it yet. If it has not arrived in a few minutes, request a new one.",
  submitted: "Document received. Our staff review it and you get a notification and a mail when it is decided.",
  "switched-off": "Mailbox codes are switched off for this domain. Nobody gets a code for it, in any account, until you switch them on again.",
  "switched-on": "Mailbox codes are switched on again for this domain.",
  removed: "Domain removed. We keep its ownership proofs and the authorization records of earlier assessments. You can add it again at any time.",
};

export function noticeMessage(code: string | undefined, t?: T): string | null {
  if (!code) return null;
  if (t) return Object.hasOwn(NOTICE_MESSAGES, code) ? t(`notices.${code}`) : null;
  return NOTICE_MESSAGES[code] ?? null;
}
