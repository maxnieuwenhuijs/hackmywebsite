// Where to go after sign-in.
//
// A signed-out visitor who asked for a page is sent to /login?next=<that page>, and the
// page travels through the sign-in mail and the confirmation page so the visitor lands
// there afterwards. `next` comes from the address bar, so it is hostile input: it may
// only ever name a page on our own site. Anything else means the dashboard.
//
// No imports on purpose: unit tests load this file directly (tests/unit/mail-return-path.test.mjs).

/** Where a sign-in lands when no page, or no acceptable page, was asked for. */
export const DEFAULT_RETURN_PATH = "/dashboard";

const MAX_LENGTH = 512;
// Parsing needs some origin. This one can never be a real host.
const PARSE_BASE = "http://return-path.invalid";

/** A backslash, a control character, whitespace, or one of the two Unicode line separators. */
function hasForbiddenCharacter(value: string): boolean {
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code === 92 || code <= 32 || (code >= 127 && code <= 159) || code === 0x2028 || code === 0x2029) return true;
  }
  return false;
}

/**
 * The path on our own site that `value` names, or null.
 *
 * Accepted: one leading slash, then a path and an optional query, for example
 * "/assessments/abc?tab=report". Refused: another host in any spelling ("//host",
 * "/\host", "https://host"), a backslash, a control character or whitespace anywhere
 * (browsers drop tabs and line breaks inside an address, which turns "/<tab>/host" into
 * "//host"), dot segments that resolve to a second slash, and pages that are not a
 * destination: /api, /_next and /login itself.
 */
export function safeReturnPath(value: unknown): string | null {
  if (typeof value !== "string") return null;
  if (value.length === 0 || value.length > MAX_LENGTH) return null;
  if (value[0] !== "/" || value[1] === "/") return null;
  if (hasForbiddenCharacter(value)) return null;

  let url: URL;
  try {
    url = new URL(value, PARSE_BASE);
  } catch {
    return null;
  }
  // The parser must agree that this stays on the base: same origin, no user name, no port tricks.
  if (url.origin !== PARSE_BASE || url.username || url.password) return null;
  // "/.//host" passes the checks above and resolves to "//host".
  const path = url.pathname;
  if (!path.startsWith("/") || path.startsWith("//")) return null;
  if (path === "/api" || path.startsWith("/api/") || path.startsWith("/_next/") || path === "/login" || path.startsWith("/login/")) return null;
  return `${path}${url.search}`;
}

/**
 * The same check for a full address, as Auth.js hands it around ("https://our-host/wallet").
 * `origin` is our own public origin: an address on any other origin is refused, and so is a
 * path that would not pass safeReturnPath on its own.
 */
export function returnPathFromUrl(value: unknown, origin: string | null | undefined): string | null {
  if (typeof value !== "string" || value.length === 0 || value.length > MAX_LENGTH + 200) return null;
  if (value.startsWith("/")) return safeReturnPath(value);
  if (!origin) return null;
  let own: string;
  let url: URL;
  try {
    own = new URL(origin).origin;
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.origin !== own || url.username || url.password) return null;
  return safeReturnPath(`${url.pathname}${url.search}`);
}

/** The login address that remembers `path`, or plain "/login" when there is nothing safe to remember. */
export function loginPathFor(path: unknown): string {
  const safe = safeReturnPath(path);
  if (!safe || safe === DEFAULT_RETURN_PATH) return "/login";
  return `/login?next=${encodeURIComponent(safe)}`;
}
