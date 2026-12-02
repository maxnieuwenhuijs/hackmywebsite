import { createHmac, timingSafeEqual } from "node:crypto";
import { devFlag } from "@/lib/dev-flags";

// A one-click admin session for local work, without email or an account.
//
// It exists only where devFlag("ALLOW_DEV_ADMIN") says so: a development build, or a
// production build served on a local address. On a real host the switch is ignored,
// the cookie is never read and the routes answer 404. There is no built-in signing
// secret: without DEV_ADMIN_SECRET or AUTH_SECRET the dev admin stays off.

export const DEV_ADMIN_COOKIE = "hmw_dev_admin";
export const DEV_ADMIN_TTL_SECONDS = 12 * 60 * 60;
export const DEV_ADMIN_EMAIL = "dev@hackmywebsite.ai";

function secret(): string | null {
  const value = (process.env.DEV_ADMIN_SECRET || process.env.AUTH_SECRET || "").trim();
  return value.length >= 16 ? value : null;
}

export function devAdminEnabled(): boolean {
  return devFlag("ALLOW_DEV_ADMIN") && secret() !== null;
}

function sign(payload: string, key: string): string {
  return createHmac("sha256", key).update(payload).digest("hex");
}

export function signDevAdminToken(expiresAt: number): string {
  const key = secret();
  if (!key) throw new Error("The dev admin needs DEV_ADMIN_SECRET or AUTH_SECRET (16 characters or more).");
  const payload = `admin.${Math.floor(expiresAt)}`;
  return `${payload}.${sign(payload, key)}`;
}

export function verifyDevAdminToken(value: string | undefined | null, now: number = Date.now()): boolean {
  const key = secret();
  if (!key || !value) return false;
  const parts = value.split(".");
  if (parts.length !== 3) return false;
  const [role, expiresRaw, signature] = parts;
  if (role !== "admin" || !/^\d{1,16}$/.test(expiresRaw)) return false;
  const expiresAt = Number(expiresRaw);
  // Expired, or dated further ahead than this server would ever have issued.
  if (expiresAt < now || expiresAt > now + (DEV_ADMIN_TTL_SECONDS + 60) * 1000) return false;

  const expected = Buffer.from(sign(`admin.${expiresRaw}`, key), "utf8");
  const given = Buffer.from(signature, "utf8");
  if (expected.length !== given.length) return false;
  return timingSafeEqual(expected, given);
}

export function devAdminCookieOptions() {
  return {
    httpOnly: true,
    sameSite: "lax" as const,
    secure: process.env.DEV_ADMIN_SECURE === "1",
    path: "/",
    maxAge: DEV_ADMIN_TTL_SECONDS,
  };
}

/** The dev admin behind this request, or null. Always null on a real host. */
export async function getDevAdmin(): Promise<{ email: string; role: "ADMIN" } | null> {
  if (!devAdminEnabled()) return null;
  const { cookies } = await import("next/headers");
  const store = await cookies();
  if (!verifyDevAdminToken(store.get(DEV_ADMIN_COOKIE)?.value)) return null;
  return { email: DEV_ADMIN_EMAIL, role: "ADMIN" };
}
