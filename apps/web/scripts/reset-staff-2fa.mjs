// Break-glass: reset the second factor of one staff account from a shell on the server.
//
// For the day nobody can get into the staff console (every phone and every recovery code is
// lost), so no admin is left to reset anyone on /admin/customers. It does what that reset does:
// it removes the account's authenticator key and recovery codes, ends every session of the
// account, and writes the audit row staff.2fa.reset, here with the actor "cli". The account sets
// up a new authenticator app at its next sign-in.
//
// Usage, from apps/web with DATABASE_URL in the environment:
//   npm run staff:reset-2fa -- --email <address> --reason "<why, 10 characters or more>"
// which is node --env-file=.env.local scripts/reset-staff-2fa.mjs ... In the deploy stack
// (deploy/README.md), the migrate image carries this script and a generated client:
//   docker compose --env-file .env.production run --rm migrate node scripts/reset-staff-2fa.mjs --email <address> --reason "<why>"
//
// Exit codes: 0 reset, 1 refused (usage, no account with that address), 2 nothing to reset.
// It never prints the database address.

import os from "node:os";
import { parseArgs } from "node:util";
import { PrismaMariaDb } from "@prisma/adapter-mariadb";
import { PrismaClient } from "@prisma/client";

const USAGE = 'Usage: node scripts/reset-staff-2fa.mjs --email <staff address> --reason "<why, 10 characters or more>"';

function osUser() {
  try {
    return os.userInfo().username;
  } catch {
    return null;
  }
}

async function main() {
  let values;
  try {
    ({ values } = parseArgs({ options: { email: { type: "string" }, reason: { type: "string" }, help: { type: "boolean" } } }));
  } catch (error) {
    console.error(`${error instanceof Error ? error.message : String(error)}\n${USAGE}`);
    return 1;
  }
  if (values.help) {
    console.log(USAGE);
    return 0;
  }
  const email = String(values.email || "").trim().toLowerCase();
  const reason = String(values.reason || "").replace(/\s+/g, " ").trim().slice(0, 500);
  if (!/^[^\s@,]+@[^\s@,]+\.[^\s@,]+$/.test(email)) {
    console.error(`Give the staff address with --email.\n${USAGE}`);
    return 1;
  }
  if (reason.length < 10) {
    console.error(`Give a reason of 10 characters or more with --reason. It goes into the audit log.\n${USAGE}`);
    return 1;
  }
  if (!process.env.DATABASE_URL) {
    console.error("DATABASE_URL is not set.");
    return 1;
  }

  const url = new URL(process.env.DATABASE_URL);
  const prisma = new PrismaClient({
    adapter: new PrismaMariaDb({
      host: url.hostname,
      port: Number(url.port || 3306),
      user: decodeURIComponent(url.username),
      password: decodeURIComponent(url.password),
      database: decodeURIComponent(url.pathname.replace(/^\//, "")),
    }),
  });
  try {
    const user = await prisma.user.findUnique({ where: { email }, select: { id: true, email: true } });
    if (!user) {
      console.error(`No account has the address ${email}. Nothing was changed.`);
      return 1;
    }
    // Staff of every role have a second factor (S3d): ADMIN_EMAILS, OPS_EMAILS and SUPPORT_EMAILS.
    const lists = ["ADMIN_EMAILS", "OPS_EMAILS", "SUPPORT_EMAILS"];
    const staff = lists.flatMap((name) => (process.env[name] || "").split(",")).map((value) => value.trim().toLowerCase()).filter(Boolean);
    if (staff.length > 0 && !staff.includes(email)) console.log(`Note: ${email} is not on a staff list (${lists.join(", ")}) in this environment.`);

    const row = await prisma.$transaction(async (tx) => {
      const factor = await tx.staffTwoFactor.findUnique({ where: { userId: user.id }, select: { createdAt: true } });
      if (!factor) return null;
      const recoveryCodesLeft = await tx.staffRecoveryCode.count({ where: { userId: user.id, usedAt: null } });
      await tx.staffRecoveryCode.deleteMany({ where: { userId: user.id } });
      await tx.staffTwoFactor.delete({ where: { userId: user.id } });
      // Every session of the account ends, as with a reset by another admin.
      await tx.user.update({ where: { id: user.id }, data: { sessionsValidFrom: new Date() } });
      return tx.auditLog.create({
        data: {
          actor: "cli",
          action: "staff.2fa.reset",
          target: `user:${user.id}`,
          userId: user.id,
          meta: {
            reason,
            via: "scripts/reset-staff-2fa.mjs",
            host: os.hostname(),
            osUser: osUser(),
            setUpAt: factor.createdAt.toISOString(),
            recoveryCodesLeft,
            sessionsEnded: true,
          },
        },
        select: { id: true },
      });
    });
    if (!row) {
      console.log(`${email} has no second factor. Nothing was changed: it sets one up at its next sign-in.`);
      return 2;
    }
    console.log(`Second factor of ${email} reset. Every session of the account has ended.`);
    console.log("At its next sign-in it sets up a new authenticator app.");
    console.log(`Audit row ${row.id}: staff.2fa.reset by cli.`);
    return 0;
  } finally {
    await prisma.$disconnect();
  }
}

process.exitCode = await main();
