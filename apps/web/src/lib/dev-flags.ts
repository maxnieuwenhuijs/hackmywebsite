// Development switches (ALLOW_DEV_*, DEMO_MODE, RATE_LIMIT_DISABLED) are honoured on a
// local deployment only. On a real host they are ignored, whatever the environment says,
// so a forgotten flag can never open a sign-in bypass in production.
//
// Use devFlag("ALLOW_DEV_LOGIN") everywhere instead of reading process.env directly.
// This module has no imports on purpose: unit tests load it without the app.

const DEV_FLAGS = [
  "ALLOW_DEV_LOGIN",
  "ALLOW_DEV_ADMIN",
  "ALLOW_DEV_PAYMENTS",
  "ALLOW_DEV_EMAIL",
  "ALLOW_DEV_VERIFICATION",
  "DEMO_MODE",
  "RATE_LIMIT_DISABLED",
] as const;

export type DevFlag = (typeof DEV_FLAGS)[number];

type Env = Record<string, string | undefined>;

function isLocalHost(hostname: string) {
  const host = hostname.toLowerCase();
  return (
    host === "localhost" ||
    host === "127.0.0.1" ||
    host === "[::1]" ||
    host === "::1" ||
    host.endsWith(".localhost") ||
    host.endsWith(".test")
  );
}

/** True outside production builds, and for a production build that is served on a local address. */
export function isLocalDeployment(env: Env = process.env): boolean {
  if (env.NODE_ENV !== "production") return true;
  const raw = env.AUTH_URL || env.NEXT_PUBLIC_APP_URL || "";
  try {
    return isLocalHost(new URL(raw).hostname);
  } catch {
    return false;
  }
}

/** Whether a development switch is on AND allowed to be on here. */
export function devFlag(name: DevFlag, env: Env = process.env): boolean {
  return env[name] === "1" && isLocalDeployment(env);
}

/** Switches that are set to 1 but ignored because this is not a local deployment. */
export function ignoredDevFlags(env: Env = process.env): DevFlag[] {
  if (isLocalDeployment(env)) return [];
  return DEV_FLAGS.filter((name) => env[name] === "1");
}
