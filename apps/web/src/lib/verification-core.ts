// The rules of domain ownership verification, without database or network:
// which hosts we accept, which addresses are public, which mailbox may receive
// a code, what a customer must publish and how we recognise it.
//
// Only Node built-ins are imported here on purpose: the unit tests load this
// file directly (tests/unit/verify-core.test.mjs).

import { createHash, createHmac, randomInt, timingSafeEqual } from "node:crypto";
import { BlockList, isIP } from "node:net";

export const VERIFICATION_VALID_DAYS = 90;
export const EXPIRY_REMINDER_DAYS = 7;
/** D4: a run that waits for a new proof is cancelled at no charge after this many days. The run area enforces it. */
export const PARKED_RUN_DAYS = 7;
export const TXT_LABEL = "_hackmywebsite";
export const WELL_KNOWN_PATH = "/.well-known/hackmywebsite-verification.txt";
export const META_NAME = "hackmywebsite-verification";
export const VALUE_PREFIX = "hmw-verify=";

export const CODE_TTL_MINUTES = 15;
export const CODE_MAX_ATTEMPTS = 5;

/**
 * What of a failed check is worth showing next to what it means: an address, a status or an error code, without
 * the English sentence around it. Null when the sentence (verification.ts, verification-net.ts) holds nothing that
 * reads the same in every language.
 */
export function checkFacts(detail: string): string | null {
  const status = /^(\S+) answered with status (\d+)\.$/.exec(detail);
  if (status) return `${status[1]} · HTTP ${status[2]}`;
  for (const sentence of [
    /^The (?:file at|head of) (\S+) (?:does not|has no) /,
    /^The \S+ meta tag at (\S+) does not /,
    /^The \S+ lookup for (\S+) failed \((\S+)\)\.$/,
    /^(?:The HTTPS certificate of|Could not connect to) (\S+) (?:was not accepted )?\((\S+)\)\.$/,
    /^(\S+) resolves to (.+), which is not a public address\.$/,
    /^The host redirects to (\S+), which is not followed\.$/,
  ]) {
    const found = sentence.exec(detail);
    if (found) return found.slice(1).join(" · ");
  }
  return null;
}

/** Digits of a role-mailbox code: 100,000,000 possible codes (S4). */
export const CODE_DIGITS = 8;

// Code requests for one host (S4). The owner of a host is an account whose own domain row for it
// holds a valid verification. Every other account that holds the host shares one quota, and its
// requests never count against an owner, who has an allowance of its own.

/** Codes an owner may request for its host per hour. */
export const OWNER_CODE_SENDS_PER_HOUR = 5;
/** Codes all other accounts together may request for one host per hour, and per 24 hours. */
export const OTHER_CODE_SENDS_PER_HOUR = 3;
export const OTHER_CODE_SENDS_PER_DAY = 10;

export const FILE_MAX_BYTES = 64 * 1024;
export const PAGE_MAX_BYTES = 512 * 1024;
export const MAX_REDIRECTS = 3;

export const MAX_DOCUMENT_BYTES = 10 * 1024 * 1024;

// ---------------------------------------------------------------- hostnames

export type HostRefusal =
  | "empty"
  | "invalid"
  | "port"
  | "ip"
  | "single-label"
  | "local"
  | "suffix"
  | "government"
  | "too-long";

export type HostCheck = { ok: true; host: string } | { ok: false; reason: HostRefusal };

const LABEL = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;
const TLD = /^([a-z]{2,63}|xn--[a-z0-9-]{1,59})$/;

// Names that never belong to a public website (RFC 6761, RFC 6762, RFC 8375 and common intranet zones).
const LOCAL_TLDS = new Set([
  "localhost",
  "local",
  "localdomain",
  "internal",
  "intranet",
  "lan",
  "home",
  "corp",
  "private",
  "onion",
  "invalid",
  "example",
  "alt",
  "arpa",
]);

// Government and military zones: the top-level domains and the same labels under a country code.
const GOVERNMENT_LABELS = new Set(["gov", "mil", "gob", "gouv", "govt"]);

// Second-level labels that registries hand out under a country code (co.uk, com.au, ac.jp).
const GENERIC_SECOND_LEVEL = new Set(["co", "com", "net", "org", "edu", "ac", "or", "ne", "go"]);

// Suffixes under which other people register names. Not the full Public Suffix List:
// the country-code rule above plus the registries and hosting platforms seen most.
const KNOWN_SUFFIXES = new Set([
  // registry second levels the generic rule does not catch
  "me.uk", "ltd.uk", "plc.uk", "sch.uk", "nhs.uk", "police.uk",
  "id.au", "asn.au", "school.nz", "geek.nz", "gen.nz", "kiwi.nz", "maori.nz",
  "ad.jp", "ed.jp", "gr.jp", "lg.jp", "firm.in", "gen.in", "ind.in", "res.in", "nic.in",
  "web.za", "nom.es", "nom.br", "eti.br", "adv.br", "blog.br", "ind.br", "art.br",
  "com.de", "uk.com", "us.com", "eu.com", "de.com", "gb.com", "gb.net", "uk.net", "se.net", "in.net", "eu.org",
  // hosting and tunnelling platforms
  "github.io", "gitlab.io", "bitbucket.io", "codeberg.page", "sourceforge.io", "readthedocs.io", "gitbook.io",
  "herokuapp.com", "herokudns.com", "vercel.app", "now.sh", "netlify.app", "pages.dev", "workers.dev", "r2.dev",
  "web.app", "firebaseapp.com", "appspot.com", "run.app", "cloudfunctions.net", "googleusercontent.com",
  "azurewebsites.net", "azurestaticapps.net", "cloudapp.net", "cloudapp.azure.com", "blob.core.windows.net",
  "cloudfront.net", "amazonaws.com", "s3.amazonaws.com", "elasticbeanstalk.com", "awsapprunner.com",
  "ondigitalocean.app", "digitaloceanspaces.com", "onrender.com", "fly.dev", "railway.app", "up.railway.app",
  "glitch.me", "repl.co", "replit.app", "replit.dev", "surge.sh", "deno.dev", "supabase.co", "hf.space",
  "streamlit.app", "pythonanywhere.com", "000webhostapp.com", "altervista.org", "backblazeb2.com",
  "blogspot.com", "wordpress.com", "wixsite.com", "weebly.com", "tumblr.com", "myshopify.com", "webflow.io",
  "framer.app", "framer.website", "bubbleapps.io", "notion.site", "carrd.co", "godaddysites.com", "translate.goog",
  "ngrok.io", "ngrok.app", "ngrok-free.app", "ngrok-free.dev", "trycloudflare.com", "loca.lt",
  "duckdns.org", "dyndns.org", "ddns.net", "hopto.org", "zapto.org", "sytes.net", "no-ip.org", "nip.io", "sslip.io", "xip.io",
]);

/** True for a name that is a registry or platform suffix itself, not a name somebody can own. */
export function isPublicSuffix(host: string): boolean {
  const labels = host.split(".");
  if (labels.length < 2) return true;
  if (KNOWN_SUFFIXES.has(host)) return true;
  const tld = labels[labels.length - 1];
  return labels.length === 2 && tld.length === 2 && GENERIC_SECOND_LEVEL.has(labels[0]);
}

/** The domain somebody registered that this name is in: example.co.uk for shop.example.co.uk. */
export function registeredDomain(name: string): string | null {
  const labels = name.split(".");
  for (let from = labels.length - 1; from >= 0; from -= 1) {
    const candidate = labels.slice(from).join(".");
    if (!isPublicSuffix(candidate)) return candidate;
  }
  return null;
}

/**
 * Turn what a customer typed (a hostname or a URL) into the hostname we verify,
 * or say why it is refused. "www." is dropped: one proof covers the host and its www form.
 * allowTestTld accepts the reserved .test zone, which only a local deployment uses.
 */
export function checkHost(input: unknown, options: { allowTestTld?: boolean } = {}): HostCheck {
  const raw = String(input ?? "").trim();
  if (!raw) return { ok: false, reason: "empty" };
  if (raw.length > 2048) return { ok: false, reason: "invalid" };

  let url: URL;
  try {
    url = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? new URL(raw) : new URL(`https://${raw}`);
  } catch {
    return { ok: false, reason: "invalid" };
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return { ok: false, reason: "invalid" };
  if (url.port) return { ok: false, reason: "port" };

  let host = url.hostname.toLowerCase();
  if (host.startsWith("[") || host.includes(":")) return { ok: false, reason: "ip" };
  if (host.endsWith(".")) host = host.slice(0, -1);
  // The URL parser has already turned every numeric spelling (127.1, 0x7f.1, 2130706433) into dotted form.
  if (/^\d+(\.\d+){3}$/.test(host)) return { ok: false, reason: "ip" };
  if (host.startsWith("www.")) host = host.slice(4);
  if (!host) return { ok: false, reason: "invalid" };
  if (host.length > 190) return { ok: false, reason: "too-long" };

  const labels = host.split(".");
  if (labels.some((label) => !LABEL.test(label))) return { ok: false, reason: "invalid" };
  if (labels.length < 2) return { ok: false, reason: "single-label" };

  const tld = labels[labels.length - 1];
  if (LOCAL_TLDS.has(tld)) return { ok: false, reason: "local" };
  if (tld === "test" && !options.allowTestTld) return { ok: false, reason: "local" };
  if (!TLD.test(tld)) return { ok: false, reason: "invalid" };
  if (tld === "gov" || tld === "mil") return { ok: false, reason: "government" };
  if (tld.length === 2 && GOVERNMENT_LABELS.has(labels[labels.length - 2])) return { ok: false, reason: "government" };
  if (isPublicSuffix(host)) return { ok: false, reason: "suffix" };
  return { ok: true, host };
}

// ---------------------------------------------------------------- addresses

const blocked4 = new BlockList();
for (const [prefix, bits] of [
  ["0.0.0.0", 8], // "this network"
  ["10.0.0.0", 8], // private
  ["100.64.0.0", 10], // carrier-grade NAT, also some cloud metadata services
  ["127.0.0.0", 8], // loopback
  ["169.254.0.0", 16], // link-local, cloud metadata (169.254.169.254)
  ["172.16.0.0", 12], // private
  ["192.0.0.0", 24], // IETF protocol assignments
  ["192.0.2.0", 24], // documentation
  ["192.88.99.0", 24], // 6to4 relay
  ["192.168.0.0", 16], // private
  ["198.18.0.0", 15], // benchmarking
  ["198.51.100.0", 24], // documentation
  ["203.0.113.0", 24], // documentation
  ["224.0.0.0", 4], // multicast
  ["240.0.0.0", 4], // reserved, broadcast
] as const) {
  blocked4.addSubnet(prefix, bits, "ipv4");
}

// IPv6: only global unicast (2000::/3) counts as public, minus the special blocks inside it.
const global6 = new BlockList();
global6.addSubnet("2000::", 3, "ipv6");
const blocked6 = new BlockList();
for (const [prefix, bits] of [
  ["2001::", 23], // Teredo, benchmarking, ORCHID and other IETF assignments
  ["2001:db8::", 32], // documentation
  ["2002::", 16], // 6to4
  ["3fff::", 20], // documentation
] as const) {
  blocked6.addSubnet(prefix, bits, "ipv6");
}

/** True when an address is routable on the public internet. Anything unparseable is not. */
export function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return !blocked4.check(address, "ipv4");
  if (family === 6) {
    if (address.includes("%")) return false;
    return global6.check(address, "ipv6") && !blocked6.check(address, "ipv6");
  }
  return false;
}

/** The addresses that are not public. `allow` lists exact addresses a local test stack may reach. */
export function blockedAddresses(addresses: string[], allow: string[] = []): string[] {
  return addresses.filter((address) => !allow.includes(address) && !isPublicAddress(address));
}

// ------------------------------------------------------------- role mailbox

export const ROLE_MAILBOXES = ["admin", "administrator", "hostmaster", "postmaster", "webmaster", "security", "abuse"] as const;
export type RoleMailbox = (typeof ROLE_MAILBOXES)[number];

export type MailboxCheck =
  | { ok: true; mailbox: string; local: RoleMailbox }
  | { ok: false; reason: "invalid" | "host" | "role" };

/**
 * The only addresses a verification code may go to: one role mailbox at the exact host.
 * One recipient, no display names, no lists, no plus addressing.
 */
export function parseRoleMailbox(input: unknown, host: string): MailboxCheck {
  const value = String(input ?? "").trim().toLowerCase();
  if (!/^[^\s@,;:<>()[\]"'\\]{1,64}@[^\s@,;:<>()[\]"'\\]{1,253}$/.test(value)) return { ok: false, reason: "invalid" };
  const at = value.indexOf("@");
  const local = value.slice(0, at);
  let domain = value.slice(at + 1);
  if (/[^\x00-\x7f]/.test(domain)) {
    try {
      domain = new URL(`https://${domain}`).hostname.toLowerCase();
    } catch {
      return { ok: false, reason: "invalid" };
    }
  }
  if (domain.endsWith(".")) domain = domain.slice(0, -1);
  if (domain !== host.toLowerCase()) return { ok: false, reason: "host" };
  const role = ROLE_MAILBOXES.find((name) => name === local);
  if (!role) return { ok: false, reason: "role" };
  return { ok: true, mailbox: `${role}@${host.toLowerCase()}`, local: role };
}

// Wrong codes and pauses (S4). Wrong codes are counted per host over a rolling 24 hours, across all
// codes and all accounts, the owner's included. Strangers can pause the method, never switch it
// off: only a verified owner or staff can do that.

/** The wrong code that brings the count of the last 24 hours to this number pauses the method for the host. */
export const MAILBOX_WRONG_TRIES_PER_DAY = 10;
export const MAILBOX_PAUSE_MINUTES = 15;
/** The pause with this number within 24 hours lasts MAILBOX_LONG_PAUSE_HOURS and opens a staff ticket. */
export const MAILBOX_LONG_PAUSE_AT = 3;
export const MAILBOX_LONG_PAUSE_HOURS = 24;

export type MailboxPauseDecision = { minutes: number; long: boolean; first: boolean; number: number };

/**
 * What one more wrong code does to the role mailbox of a host. `wrongTries` counts the wrong codes of
 * the last 24 hours with this one included, `pausesToday` the pauses that started in the last 24 hours
 * before it. Null: the method stays open. Otherwise a new pause starts: while the count stays at ten or
 * more, every further wrong code starts one, and the third within 24 hours is the long one.
 */
export function pauseAfterWrongTry(input: { wrongTries: number; pausesToday: number }): MailboxPauseDecision | null {
  if (input.wrongTries < MAILBOX_WRONG_TRIES_PER_DAY) return null;
  const number = Math.max(0, input.pausesToday) + 1;
  const long = number >= MAILBOX_LONG_PAUSE_AT;
  return { minutes: long ? MAILBOX_LONG_PAUSE_HOURS * 60 : MAILBOX_PAUSE_MINUTES, long, first: number === 1, number };
}

/**
 * Whether one more code may be mailed for a host. An owner counts only its own requests of the last
 * hour ("send-cap"). Everybody else shares the requests of every account that did not own the host
 * when it asked ("host-cap").
 */
export function codeRequestRefusal(input: { owner: boolean; mineLastHour: number; othersLastHour: number; othersLastDay: number }): "send-cap" | "host-cap" | null {
  if (input.owner) return input.mineLastHour >= OWNER_CODE_SENDS_PER_HOUR ? "send-cap" : null;
  if (input.othersLastHour >= OTHER_CODE_SENDS_PER_HOUR || input.othersLastDay >= OTHER_CODE_SENDS_PER_DAY) return "host-cap";
  return null;
}

// Mail providers: at these domains anybody can open a mailbox, so a role mailbox such
// as admin@ can belong to an ordinary user and says nothing about who runs the site.
// The large providers and their regional forms, plus public throwaway inboxes. Not a
// complete list: a domain that is missing here still has the code limits.
const MAIL_PROVIDER_DOMAINS = new Set([
  // Google, Apple
  "gmail.com", "googlemail.com", "icloud.com", "me.com", "mac.com",
  // Microsoft (hotmail.* and outlook.* are covered by the family rule below)
  "live.com", "msn.com", "windowslive.com", "passport.com",
  "live.co.uk", "live.ie", "live.nl", "live.be", "live.fr", "live.de", "live.at", "live.ch", "live.it", "live.se", "live.dk", "live.no", "live.fi",
  "live.ca", "live.com.au", "live.com.mx", "live.com.ar", "live.com.pt", "live.jp", "live.cn", "live.in", "live.ru", "live.co.za",
  // Yahoo and AOL (yahoo.* is covered by the family rule below)
  "ymail.com", "rocketmail.com", "aol.com", "aim.com", "aol.co.uk", "aol.de", "aol.fr", "verizon.net",
  // Privacy mail
  "proton.me", "pm.me", "protonmail.ch", "tutanota.com", "tutanota.de", "tutamail.com", "tuta.io", "tuta.com", "keemail.me",
  "fastmail.com", "fastmail.fm", "hey.com", "hushmail.com", "mailfence.com", "runbox.com", "posteo.de", "posteo.net", "mailbox.org", "zohomail.com", "zohomail.eu",
  // Germany, Austria, Switzerland (gmx.* is covered by the family rule below)
  "web.de", "mail.com", "email.com", "t-online.de", "freenet.de", "arcor.de", "bluewin.ch",
  // France, Italy, Spain, Portugal
  "orange.fr", "wanadoo.fr", "free.fr", "laposte.net", "sfr.fr", "neuf.fr", "bbox.fr", "libero.it", "virgilio.it", "tiscali.it", "alice.it", "tin.it", "sapo.pt",
  // Netherlands, Belgium, Nordics
  "ziggo.nl", "kpnmail.nl", "xs4all.nl", "hetnet.nl", "planet.nl", "home.nl", "upcmail.nl", "casema.nl", "quicknet.nl", "online.nl", "telfort.nl", "zeelandnet.nl",
  "telenet.be", "skynet.be", "proximus.be", "telia.com", "online.no",
  // United Kingdom and Ireland
  "btinternet.com", "sky.com", "virginmedia.com", "ntlworld.com", "talktalk.net", "blueyonder.co.uk", "eircom.net",
  // Central and Eastern Europe (yandex.* is covered by the family rule below)
  "seznam.cz", "centrum.cz", "email.cz", "azet.sk", "wp.pl", "o2.pl", "onet.pl", "interia.pl", "op.pl", "freemail.hu", "citromail.hu", "abv.bg", "mail.bg",
  "inbox.lv", "mail.ee", "ukr.net", "i.ua", "mail.ru", "bk.ru", "list.ru", "inbox.ru", "rambler.ru", "ya.ru",
  // Americas
  "comcast.net", "att.net", "sbcglobal.net", "bellsouth.net", "cox.net", "charter.net", "earthlink.net", "juno.com", "netzero.net", "optonline.net",
  "shaw.ca", "rogers.com", "sympatico.ca", "telus.net", "uol.com.br", "bol.com.br", "terra.com.br", "ig.com.br",
  // Asia and Pacific
  "qq.com", "foxmail.com", "163.com", "126.com", "yeah.net", "139.com", "sina.com", "sina.cn", "sohu.com", "aliyun.com",
  "naver.com", "daum.net", "hanmail.net", "nate.com", "rediffmail.com", "bigpond.com", "optusnet.com.au", "xtra.co.nz", "walla.co.il", "walla.com",
  // Older portals and inboxes that anybody can read
  "lycos.com", "excite.com", "inbox.com", "mailinator.com", "guerrillamail.com", "sharklasers.com", "yopmail.com", "10minutemail.com", "trashmail.com", "temp-mail.org",
]);

// Brands whose mail domains exist under many country codes: hotmail.fr, outlook.com.br, yahoo.co.uk, gmx.at.
const MAIL_PROVIDER_FAMILIES = new Set(["hotmail", "outlook", "yahoo", "gmx", "yandex", "protonmail"]);

/** True for a domain where anybody can open a mailbox. The role-mailbox method is not offered there. */
export function isMailProviderDomain(host: string): boolean {
  const name = host.toLowerCase().replace(/\.$/, "");
  if (MAIL_PROVIDER_DOMAINS.has(name)) return true;
  const labels = name.split(".");
  if (!MAIL_PROVIDER_FAMILIES.has(labels[0])) return false;
  // The brand directly under .com, .net or a country code, or under a second level such as co.uk or com.br.
  if (labels.length === 2) return labels[1] === "com" || labels[1] === "net" || labels[1].length === 2;
  return labels.length === 3 && labels[2].length === 2 && GENERIC_SECOND_LEVEL.has(labels[1]);
}

// ------------------------------------------------------------ publish value

/**
 * The value a customer publishes (TXT record, file or meta tag) to prove control.
 * It is stable for a domain, so it can be shown again at any time, and it changes
 * only when verificationVersion is raised (after a revocation).
 *
 * No secret goes into it on purpose. The value is public by design, and knowing it
 * helps nobody: it only counts when it appears on the host itself, and it belongs
 * to one account's domain row.
 */
export function publishValue(domainId: string, version: number): string {
  const digest = createHash("sha256").update(`hackmywebsite-verification:v1:${domainId}:${version}`).digest("hex");
  return `${VALUE_PREFIX}${digest.slice(0, 40)}`;
}

export function txtRecordName(host: string) {
  return `${TXT_LABEL}.${host}`;
}

export function fileUrl(host: string) {
  return `https://${host}${WELL_KNOWN_PATH}`;
}

export function metaTag(value: string) {
  return `<meta name="${META_NAME}" content="${value}">`;
}

/** TXT records as plain strings. A record arrives in chunks of at most 255 bytes. */
export function txtValues(records: string[][]): string[] {
  return records.map((chunks) => chunks.join("").trim().replace(/^"(.*)"$/, "$1").trim());
}

/** Exact match of one TXT record, never a substring. */
export function txtMatches(records: string[][], value: string): boolean {
  return txtValues(records).includes(value);
}

/** The file proves control when one of its lines is exactly the value. Several accounts can share the file. */
export function fileMatches(body: string, value: string): boolean {
  return body
    .replace(/^\uFEFF/, "")
    .split(/\r?\n/)
    .slice(0, 200)
    .some((line) => line.trim() === value);
}

const HEAD_ELEMENTS = new Set(["html", "head", "title", "base", "link", "meta", "style", "script", "noscript", "template"]);

function decodeEntities(value: string) {
  return value
    .replace(/&#x([0-9a-f]{1,6});/gi, (_, hex: string) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d{1,7});/g, (_, dec: string) => String.fromCodePoint(Number(dec)))
    .replace(/&quot;/gi, '"')
    .replace(/&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&equals;/gi, "=")
    .replace(/&amp;/gi, "&");
}

function parseAttributes(source: string): Map<string, string> {
  const attributes = new Map<string, string>();
  // An unquoted value may contain "=": browsers accept it, and the publish value has one.
  const pattern = /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'<>`]+)))?/g;
  for (const match of source.matchAll(pattern)) {
    const name = match[1].toLowerCase();
    // The first occurrence wins, as in a browser.
    if (!attributes.has(name)) attributes.set(name, match[2] ?? match[3] ?? match[4] ?? "");
  }
  return attributes;
}

/**
 * The content values of <meta name="hackmywebsite-verification"> tags that are really
 * in the document head. Text inside comments, scripts and styles is not markup, and
 * the head ends at the first element that cannot be in it. A tag that a visitor
 * managed to place in the page body therefore proves nothing.
 */
export function extractMetaValues(html: string): string[] {
  let head = html.slice(0, 2_000_000);
  head = head.replace(/<!--[\s\S]*?(?:-->|$)/g, " ");
  head = head.replace(/<(script|style|noscript|template|title|textarea|xmp|iframe|noembed|noframes)\b[\s\S]*?(?:<\/\1\s*>|$)/gi, " ");
  for (const tag of head.matchAll(/<([a-zA-Z][a-zA-Z0-9-]*)\b[^>]*>/g)) {
    if (!HEAD_ELEMENTS.has(tag[1].toLowerCase())) {
      head = head.slice(0, tag.index);
      break;
    }
  }
  const values: string[] = [];
  for (const tag of head.matchAll(/<meta\b([^>]*)>/gi)) {
    const attributes = parseAttributes(tag[1]);
    if ((attributes.get("name") || "").trim().toLowerCase() !== META_NAME) continue;
    const content = attributes.get("content");
    if (content !== undefined) values.push(decodeEntities(content).trim());
  }
  return values;
}

export function metaMatches(html: string, value: string): boolean {
  return extractMetaValues(html).includes(value);
}

/** A redirect is followed only to the same host or its www form, over HTTPS on the standard port. */
export function redirectAllowed(next: URL, baseHost: string): boolean {
  if (next.protocol !== "https:") return false;
  if (next.port) return false;
  if (next.username || next.password) return false;
  const host = next.hostname.toLowerCase().replace(/\.$/, "");
  const base = baseHost.toLowerCase();
  return host === base || host === `www.${base}`;
}

// -------------------------------------------------------------- email codes

/** Eight digits from the system's cryptographic random source. */
export function generateCode(): string {
  return randomInt(0, 10 ** CODE_DIGITS).toString().padStart(CODE_DIGITS, "0");
}

/** What a customer typed, reduced to eight digits, or null. Spaces and dashes are allowed; six digits are not. */
export function normalizeCode(input: unknown): string | null {
  const digits = String(input ?? "").replace(/[\s-]/g, "");
  return digits.length === CODE_DIGITS && /^\d+$/.test(digits) ? digits : null;
}

/** Codes are stored as a keyed hash, bound to the domain row they were issued for. */
export function hashCode(code: string, salt: string, pepper: string): string {
  return createHmac("sha256", pepper).update(`domain-code:${salt}:${code}`).digest("hex");
}

export function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

// ----------------------------------------------------------- proof records

/** JSON with sorted keys, so the same evidence always hashes to the same value. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, item]) => item !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`).join(",")}}`;
}

export function evidenceHash(evidence: unknown): string {
  return createHash("sha256").update(canonicalJson(evidence)).digest("hex");
}

export function sha256Hex(data: string | Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}

/** What one proof covers. Stored with every proof and shown to staff during an abuse inquiry. */
export function proofScope(host: string) {
  return {
    hosts: [host, `www.${host}`],
    scheme: "https",
    port: 443,
    coverage: "The exact hostname and its www form. Other subdomains are separate domains.",
  };
}

export function validUntilFrom(verifiedAt: Date): Date {
  return new Date(verifiedAt.getTime() + VERIFICATION_VALID_DAYS * 24 * 60 * 60 * 1000);
}

// ------------------------------------------------------ signed authorization

export type DocumentType = { ext: "pdf" | "png" | "jpg"; contentType: string };

/** The type of an uploaded document by its first bytes. The file name and browser-sent type are ignored. */
export function detectDocumentType(bytes: Uint8Array): DocumentType | null {
  const starts = (signature: number[]) => signature.every((byte, index) => bytes[index] === byte);
  if (starts([0x25, 0x50, 0x44, 0x46, 0x2d])) return { ext: "pdf", contentType: "application/pdf" };
  if (starts([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return { ext: "png", contentType: "image/png" };
  if (starts([0xff, 0xd8, 0xff])) return { ext: "jpg", contentType: "image/jpeg" };
  return null;
}

/** A file name that is safe to show and to send in a download header. */
export function cleanFileName(name: unknown): string {
  const base = String(name ?? "").split(/[\\/]/).pop() || "";
  const cleaned = base.replace(/[^A-Za-z0-9._ -]/g, "_").replace(/\s+/g, " ").trim().slice(0, 120);
  return cleaned || "document";
}

export type SignerFields = { name: string; title: string; organisation: string; email: string; phone: string };
export type SignerField = keyof SignerFields;

function cleanText(value: unknown, max: number) {
  return String(value ?? "")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}

/** The person who signed the authorization. Every field is required. */
export function parseSignerFields(input: Record<string, unknown>): { ok: true; signer: SignerFields } | { ok: false; field: SignerField } {
  const signer: SignerFields = {
    name: cleanText(input.name, 120),
    title: cleanText(input.title, 120),
    organisation: cleanText(input.organisation, 160),
    email: cleanText(input.email, 190).toLowerCase(),
    phone: cleanText(input.phone, 40),
  };
  if (signer.name.length < 2) return { ok: false, field: "name" };
  if (signer.title.length < 2) return { ok: false, field: "title" };
  if (signer.organisation.length < 2) return { ok: false, field: "organisation" };
  if (!/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]{2,}$/.test(signer.email)) return { ok: false, field: "email" };
  if (!/^\+?[0-9][0-9 ()./-]{5,30}$/.test(signer.phone)) return { ok: false, field: "phone" };
  return { ok: true, signer };
}

/** How staff confirmed that the signer exists and may authorize testing. */
export const REVIEW_CHANNELS = {
  phone: "Phone call to a published number of the organisation",
  email: "Email to a role address of the organisation",
  video: "Video call",
  "in-person": "In person",
  other: "Other, described in the note",
} as const;

export type ReviewChannel = keyof typeof REVIEW_CHANNELS;

export function isReviewChannel(value: string): value is ReviewChannel {
  return Object.prototype.hasOwnProperty.call(REVIEW_CHANNELS, value);
}

/**
 * What staff did before they reject a request (D6). A document that is wrong on its
 * face needs no contact with the signer, and that is then what the record says.
 */
export const REJECTION_CHANNELS = {
  none: "No contact: the document itself was not acceptable",
  ...REVIEW_CHANNELS,
} as const;

export type RejectionChannel = keyof typeof REJECTION_CHANNELS;

export function isRejectionChannel(value: string): value is RejectionChannel {
  return Object.prototype.hasOwnProperty.call(REJECTION_CHANNELS, value);
}

/**
 * The statement has versions, because a signer agrees to its exact words. A request
 * keeps the version it was signed under, and its validity is counted the way that
 * version says:
 *   1  "valid for 90 days from the date of signature"
 *   2  "valid for 90 days from the day hackmywebsite.ai confirms it"
 *   3  the same 90 days as version 2. The two sentences became a document of twelve articles
 *      (src/lib/authorization-letter.ts), offered as a PDF with a checksum of its text on every page.
 *   4  version 3 with the data processing agreement of 90 days reworded; the same 90 days of validity.
 */
export const STATEMENT_VERSION = "4";

export const STATEMENT_VALIDITY: Record<string, string> = {
  "1": "90 days from the date of signature",
  "2": "90 days from the day we confirm it",
  "3": "90 days from the day we confirm it",
  "4": "90 days from the day we confirm it",
};

/** The version a stored request was signed under. Requests from before versions existed are version 1. */
export function statementVersionOf(value: unknown): string {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(STATEMENT_VALIDITY, value) ? value : "1";
}

/** The versions that were two sentences in a text file. No new request is signed under them. */
export type LegacyStatementVersion = "1" | "2";

/** What a signer declared under version 1 or 2, as one paragraph. */
export function legacyStatementBody(version: LegacyStatementVersion): string {
  const validity = version === "1" ? "from the date of signature" : "from the day hackmywebsite.ai confirms it with me";
  return (
    "I confirm that I am authorized to permit security testing of the target named above, and that the account named above may order active security assessments of this target through hackmywebsite.ai. " +
    `Tests can include attack attempts against the site. This authorization is valid for 90 days ${validity}, unless I withdraw it earlier in writing.`
  );
}

/**
 * The text file a signer downloaded under version 1 or 2, kept as it was: a request keeps the
 * words it was signed under. The statement of today is in src/lib/authorization-letter.ts.
 */
export function legacyAuthorizationLetter(input: { host: string; accountEmail: string; reference: string; date: Date; version: LegacyStatementVersion }): string {
  const day = input.date.toISOString().slice(0, 10);
  const version = input.version;
  const validity =
    version === "1"
      ? ["through hackmywebsite.ai. Tests can include attack attempts against the site. This", "authorization is valid for 90 days from the date of signature, unless I withdraw it earlier", "in writing."]
      : [
          "through hackmywebsite.ai. Tests can include attack attempts against the site. This",
          "authorization is valid for 90 days from the day hackmywebsite.ai confirms it with me,",
          "unless I withdraw it earlier in writing.",
        ];
  return [
    "AUTHORIZATION FOR SECURITY TESTING",
    "",
    `Target: ${input.host} and www.${input.host}`,
    `Requested by the hackmywebsite.ai account: ${input.accountEmail}`,
    `Reference: ${input.reference}`,
    `Date of issue: ${day}`,
    ...(version === "1" ? [] : [`Statement version: ${version}`]),
    "",
    "I confirm that I am authorized to permit security testing of the target named above,",
    "and that the account named above may order active security assessments of this target",
    ...validity,
    "",
    "Name:",
    "Title:",
    "Organisation:",
    "Business email:",
    "Phone:",
    "",
    "Signature:                                Date:",
    "",
  ].join("\n");
}
