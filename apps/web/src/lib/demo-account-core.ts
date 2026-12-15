import { scryptSync, timingSafeEqual } from "node:crypto";

// The shared demo account (https://hackmywebsite.ai/demo): the rules without a database.
//
// Everyone with the demo name and password signs in to the same account. It shows one finished test of
// demosite.com with its report, and it may look at everything but change nothing: requireWriter()
// (src/lib/authz.ts) refuses every form of the portal for it, and the API routes that change something
// refuse it themselves. It can never be staff (staffRoleFor in src/lib/staff-roles.ts).
// The account itself and what it shows: src/lib/demo-account.ts.

/** The address of the demo account: on our own domain, so a mail that would ever leave for it stays with us. */
export const DEMO_EMAIL = "demo@hackmywebsite.ai";
export const DEMO_USERNAME = "demo";

/** Tries of the demo name and password from one address. */
export const DEMO_SIGN_IN_LIMIT = { limit: 30, windowMs: 10 * 60_000 } as const;

/** Where a refused form sends the demo visitor: the dashboard, with a line that says why. */
export const DEMO_READ_ONLY_PATH = "/dashboard?demo=readonly";

// scrypt of the demo password. The password is shared on purpose and opens the demo account only.
const PASSWORD_SALT = "de46eb6ad4e803242a0832233c4492e4";
const PASSWORD_HASH = "4c90b9d32033929e225b24869ad6f398d49af05be518e0ba7c5f10824e9caba2";

export function isDemoEmail(email: string | null | undefined): boolean {
  return (email ?? "").trim().toLowerCase() === DEMO_EMAIL;
}

/** The name is forgiving about spaces and capitals, the password is not. */
export function demoCredentialsOk(username: unknown, password: unknown): boolean {
  if (typeof username !== "string" || typeof password !== "string") return false;
  if (username.trim().toLowerCase() !== DEMO_USERNAME || password.length > 200) return false;
  const given = scryptSync(password, PASSWORD_SALT, 32);
  return timingSafeEqual(given, Buffer.from(PASSWORD_HASH, "hex"));
}
