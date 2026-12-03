import { createHash, randomUUID } from "node:crypto";
import { PrismaMariaDb } from "@prisma/adapter-mariadb";
import { PrismaClient } from "@prisma/client";

const url = new URL(process.env.DATABASE_URL || "mysql://hmw:hmwpass@127.0.0.1:3307/hmw");
const prisma = new PrismaClient({
  adapter: new PrismaMariaDb({
    host: url.hostname,
    port: Number(url.port || 3306),
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    database: decodeURIComponent(url.pathname.replace(/^\//, "")),
  }),
});

const adminEmail = process.env.ADMIN_EMAILS?.split(",")[0]?.trim().toLowerCase() || "admin@hackmywebsite.test";
const demoEmail = "demo@hackmywebsite.test";

const admin = await prisma.user.upsert({
  where: { email: adminEmail },
  update: { role: "ADMIN", emailVerified: new Date() },
  create: { email: adminEmail, name: "Admin", role: "ADMIN", emailVerified: new Date() },
});
await prisma.wallet.upsert({ where: { userId: admin.id }, update: {}, create: { userId: admin.id } });

const demo = await prisma.user.upsert({
  where: { email: demoEmail },
  update: { role: "USER", emailVerified: new Date() },
  create: { email: demoEmail, name: "Demo owner", role: "USER", emailVerified: new Date() },
});
await prisma.wallet.upsert({ where: { userId: demo.id }, update: {}, create: { userId: demo.id } });
const demoCredit = await seedDemoCredit(demo.id);

// The demo customer has €500 to spend. The credit is written the way a real top-up
// writes it (src/lib/wallet.ts): a paid Payment, a 42-day CreditLot tied to it, a
// TOPUP ledger row and a wallet increment, so the wallet page, the ledger and the
// books check agree. Running the seed again only fills the wallet back up to €500.
async function seedDemoCredit(userId) {
  const TARGET_CENTS = 50_000;
  const DAY_MS = 24 * 60 * 60 * 1000;
  return prisma.$transaction(async (tx) => {
    const [row] = await tx.$queryRaw`SELECT id, balanceCents, heldCents FROM \`Wallet\` WHERE userId = ${userId} FOR UPDATE`;
    const balance = Number(row.balanceCents);
    const held = Number(row.heldCents);
    const inLots = (await tx.creditLot.aggregate({ where: { userId }, _sum: { remainingCents: true } }))._sum.remainingCents ?? 0;
    const ledgerRows = await tx.ledgerEntry.count({ where: { userId } });
    const added = { topUpCents: 0, backfilledCents: 0 };

    const credit = async (cents, { increment, ledger, availableBefore }) => {
      const payment = await tx.payment.create({
        data: {
          userId,
          provider: "seed",
          providerId: `seed-${randomUUID()}`,
          amountCents: cents,
          status: "PAID",
          raw: { mode: "seed" },
        },
      });
      await tx.creditLot.create({
        data: {
          userId,
          cents,
          remainingCents: cents,
          source: "seed",
          paymentId: payment.id,
          expiresAt: new Date(Date.now() + 42 * DAY_MS),
        },
      });
      if (ledger) {
        await tx.ledgerEntry.create({
          data: {
            userId,
            kind: "TOPUP",
            amountCents: cents,
            balanceAfterCents: availableBefore + cents,
            meta: { paymentId: payment.id, provider: "seed" },
          },
        });
      }
      if (increment) await tx.wallet.update({ where: { userId }, data: { balanceCents: { increment: cents } } });
    };

    // A balance that an older seed wrote straight onto the wallet gets its payment and lot,
    // and its ledger row when the ledger is still empty. The balance itself does not change.
    const untracked = balance - inLots;
    if (untracked > 0) {
      await credit(untracked, { increment: false, ledger: ledgerRows === 0, availableBefore: balance - held - untracked });
      added.backfilledCents = untracked;
    }

    const shortfall = TARGET_CENTS - (balance - held);
    if (shortfall > 0) {
      await credit(shortfall, { increment: true, ledger: true, availableBefore: balance - held });
      added.topUpCents = shortfall;
    }
    return added;
  });
}

await prisma.domain.upsert({
  where: { userId_hostname: { userId: demo.id, hostname: "demo.hackmywebsite.test" } },
  update: { status: "VERIFIED", method: "dev", verifiedMethod: "dev", verifiedAt: new Date(), expiresAt: new Date(Date.now() + 90 * 24 * 60 * 60 * 1000) },
  create: {
    userId: demo.id,
    hostname: "demo.hackmywebsite.test",
    status: "VERIFIED",
    method: "dev",
    verifiedMethod: "dev",
    verifiedAt: new Date(),
    expiresAt: new Date(Date.now() + 90 * 24 * 60 * 60 * 1000),
    evidence: { mode: "seed" },
  },
});

const pool = await prisma.egressPool.upsert({
  where: { cidr: "203.0.113.0/28" },
  update: { provider: "Demo provider", region: "EU", status: "ACTIVE", ptr: "scan-01.hackmywebsite.ai" },
  create: {
    cidr: "203.0.113.0/28",
    provider: "Demo provider",
    region: "EU",
    status: "ACTIVE",
    ptr: "scan-01.hackmywebsite.ai",
    notes: "Demo data. Replace with the leased range before production.",
  },
});

const now = Date.now();
for (let i = 12; i >= 0; i--) {
  const bucketStart = new Date(Math.floor((now - i * 5 * 60 * 1000) / (5 * 60 * 1000)) * 5 * 60 * 1000);
  await prisma.egressMetric.upsert({
    where: { ip_bucketStart: { ip: "203.0.113.10", bucketStart } },
    update: {},
    create: {
      poolId: pool.id,
      ip: "203.0.113.10",
      bucketStart,
      requests: 120 + i * 7,
      bytesIn: BigInt(2_000_000 + i * 100_000),
      bytesOut: BigInt(900_000 + i * 45_000),
      errors: i % 4,
      blocklistHits: 0,
    },
  });
}

const workerToken = process.env.WORKER_TOKEN || "local-worker-token-2026";
const workerPepper = process.env.WORKER_TOKEN_PEPPER || "local-worker-pepper";
const tokenHash = createHash("sha256").update(`${workerToken}:${workerPepper}`).digest("hex");
const worker = await prisma.worker.upsert({
  where: { name: "local-worker" },
  update: { tokenHash, status: "ONLINE", lastSeenAt: new Date(), version: "local-smoke" },
  create: {
    name: "local-worker",
    tokenHash,
    status: "ONLINE",
    version: "local-smoke",
    egressPeer: "local",
    egressIp: "203.0.113.10",
    egressRange: pool.cidr,
  },
});

console.log(JSON.stringify({ admin: admin.email, demo: demo.email, demoCredit, domain: "demo.hackmywebsite.test", pool: pool.cidr, worker: worker.name }, null, 2));
await prisma.$disconnect();
