import { generateKeyPairSync, randomBytes } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { packagePriceCents } from "@/lib/packages";
import { reportStorageRoot } from "@/lib/report-delivery";
import { DEMO_EMAIL } from "@/lib/demo-account-core";

// The shared demo account and what it shows (the rules: src/lib/demo-account-core.ts).
//
// What it shows is a demo pack on the server, in REPORT_STORAGE_DIR/demo:
//
//   pack.json     the findings and notes of the test, for the portal pages
//   report.html   the report of the test, served by src/app/demo/report/route.ts
//
// The pack is an anonymised real report, so it never goes into this public repository. Without a pack
// there is no demo: the demo sign-in says so. A newer pack on the server is taken over at the next sign-in.

type PackFinding = { title: string; severity: string; status: string; endpoint: string };
type PackNote = { agent: string; text: string; important: boolean };
type DemoPack = { runId: string; findings: PackFinding[]; thoughts: PackNote[] };

const DEMO_HOST = "demosite.com";
const DEMO_URL = "https://demosite.com/";
// The test as the report dates it: 13 December 2026, 08:46 in the Netherlands.
const QUEUED_AT = new Date("2026-12-13T07:40:00.000Z");
const STARTED_AT = new Date("2026-12-13T07:46:00.000Z");
const FINISHED_AT = new Date("2026-12-13T09:02:00.000Z");
const THRESHOLDS = [33, 66];
const DAY = 24 * 60 * 60 * 1000;

const SEVERITIES = new Set(["critical", "high", "medium", "low", "info"]);
const SEVERITY_RANK: Record<string, number> = { critical: 0, high: 1, medium: 2, low: 3, info: 4 };

function packFolder() {
  return path.join(reportStorageRoot(), "demo");
}

/** The report of the demo test, or null when the server has none. */
export async function demoReportHtml(): Promise<string | null> {
  return fs.readFile(path.join(packFolder(), "report.html"), "utf8").catch(() => null);
}

function text(value: unknown, max: number): string {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

/** Reads pack.json. Null when it is missing or not usable: then there is no demo. */
async function readPack(): Promise<{ pack: DemoPack; changedAt: Date } | null> {
  const file = path.join(packFolder(), "pack.json");
  try {
    const [raw, stat] = await Promise.all([fs.readFile(file, "utf8"), fs.stat(file)]);
    const data = JSON.parse(raw) as Partial<DemoPack>;
    const runId = text(data.runId, 64);
    if (!/^[A-Za-z0-9_-]{8,64}$/.test(runId)) return null;
    const findings = (Array.isArray(data.findings) ? data.findings : [])
      .map((entry) => ({
        title: text(entry?.title, 300),
        severity: SEVERITIES.has(String(entry?.severity)) ? String(entry.severity) : "info",
        status: entry?.status === "suspected" ? "suspected" : "confirmed",
        endpoint: text(entry?.endpoint, 500),
      }))
      .filter((entry) => entry.title);
    const thoughts = (Array.isArray(data.thoughts) ? data.thoughts : [])
      .map((entry) => ({ agent: text(entry?.agent, 40), text: text(entry?.text, 2000), important: entry?.important === true }))
      .filter((entry) => entry.text);
    if (findings.length === 0) return null;
    return { pack: { runId, findings, thoughts }, changedAt: stat.mtime };
  } catch {
    return null;
  }
}

/** A moment between the start and the end of the test. */
function during(share: number) {
  return new Date(STARTED_AT.getTime() + Math.round((FINISHED_AT.getTime() - STARTED_AT.getTime()) * share));
}

/**
 * The run of the demo account as the portal pages read it: a finished Pentest with its findings, two
 * updates and the notes of the swarm. Nothing was paid for it, so no money row belongs to it.
 */
async function writeDemoRun(client: Prisma.TransactionClient, userId: string, domainId: string, pack: DemoPack) {
  const price = packagePriceCents("PENTEST");
  const strongest = [...pack.findings].sort((left, right) => (SEVERITY_RANK[left.severity] ?? 9) - (SEVERITY_RANK[right.severity] ?? 9));
  const run = {
    userId,
    domainId,
    url: DEMO_URL,
    host: DEMO_HOST,
    mode: "PENTEST" as const,
    engine: "SWARM" as const,
    tier: "PENTEST" as const,
    status: "COMPLETE" as const,
    customerBudgetCents: price,
    internalCapCents: 0,
    chargedCents: price,
    briefingPlan: { thresholds: THRESHOLDS },
    briefingsSent: THRESHOLDS.length,
    cleanCert: false,
    language: "nl",
    queuedAt: QUEUED_AT,
    startedAt: STARTED_AT,
    finishedAt: FINISHED_AT,
    // A documentation address: the page only says that the traffic came from the address it was given.
    egressIp: "203.0.113.7",
    sourceIpMeasured: "203.0.113.7",
    sourceIpMeasuredAt: STARTED_AT,
    findings: pack.findings as unknown as Prisma.InputJsonValue,
  };
  await client.run.upsert({ where: { id: pack.runId }, update: run, create: { id: pack.runId, ...run, createdAt: QUEUED_AT } });

  await client.runBriefing.deleteMany({ where: { runId: pack.runId } });
  for (const [index, threshold] of THRESHOLDS.entries()) {
    const soFar = Math.round((pack.findings.length * threshold) / 100);
    await client.runBriefing.create({
      data: {
        runId: pack.runId,
        seq: index + 1,
        thresholdPct: threshold,
        status: "SENT",
        title: `Progress update ${index + 1} of ${THRESHOLDS.length}`,
        summary: `${soFar} findings so far at ${threshold}% of the budget.`,
        findings: strongest.slice(index * 3, index * 3 + 3).map(({ title, severity }) => ({ title, severity })),
        createdAt: during(threshold / 100),
        deliveredAt: during(threshold / 100),
      },
    });
  }

  await client.runEvent.deleteMany({ where: { runId: pack.runId } });
  for (const [index, note] of pack.thoughts.entries()) {
    await client.runEvent.create({
      data: {
        runId: pack.runId,
        seq: index + 1,
        type: "thought",
        payload: { agent: note.agent, text: note.text, important: note.important },
        createdAt: during((index + 1) / (pack.thoughts.length + 1)),
      },
    });
  }
}

/**
 * The demo account with everything it shows, made at the first demo sign-in and brought up to date
 * when the pack on the server is newer. Null when the server has no pack.
 */
export async function ensureDemoAccount(): Promise<{ id: string; email: string; name: string } | null> {
  const found = await readPack();
  if (!found || !(await demoReportHtml())) return null;
  const { pack, changedAt } = found;

  const user = await prisma.user.upsert({
    where: { email: DEMO_EMAIL },
    update: {},
    create: { email: DEMO_EMAIL, emailVerified: new Date(), name: "Demo", locale: "nl" },
    select: { id: true, email: true, name: true },
  });

  const [run, keys, domain] = await Promise.all([
    prisma.run.findUnique({ where: { id: pack.runId }, select: { userId: true, updatedAt: true } }),
    prisma.userKey.count({ where: { userId: user.id } }),
    prisma.domain.findUnique({ where: { userId_hostname: { userId: user.id, hostname: DEMO_HOST } }, select: { status: true, expiresAt: true } }),
  ]);

  // A report key nobody holds, so the portal does not ask the demo visitor to make one. The demo report is
  // never sealed to it: it is shown from the pack.
  if (keys === 0) {
    const { publicKey } = generateKeyPairSync("rsa", { modulusLength: 3072 });
    await prisma.userKey.create({
      data: {
        userId: user.id,
        keyId: `rk_demo_${randomBytes(8).toString("hex")}`,
        publicKeySpki: publicKey.export({ format: "der", type: "spki" }).toString("base64"),
        // Shaped like a real one (createReportKeyMaterial in the browser), so the report key page reads it and no phrase opens it.
        encryptedPrivateKey: JSON.stringify({ iv: randomBytes(12).toString("base64"), ciphertext: randomBytes(1800).toString("base64") }),
        kdfSalt: randomBytes(16).toString("base64"),
        kdfIters: 600_000,
      },
    });
  }

  // The proof of the demo domain is renewed well before it lapses, at the first sign-in of its last month.
  const now = Date.now();
  const proofRunsOut = domain?.status !== "VERIFIED" || !domain.expiresAt || domain.expiresAt.getTime() < now + 30 * DAY;
  if (run?.userId !== user.id || run.updatedAt < changedAt || proofRunsOut) {
    await prisma.$transaction(
      async (client) => {
        const proven = { status: "VERIFIED" as const, method: "dns", verifiedMethod: "dns", verifiedAt: QUEUED_AT, expiresAt: new Date(now + 90 * DAY) };
        const domain = await client.domain.upsert({
          where: { userId_hostname: { userId: user.id, hostname: DEMO_HOST } },
          update: proven,
          create: { userId: user.id, hostname: DEMO_HOST, ...proven, createdAt: QUEUED_AT },
          select: { id: true },
        });
        await writeDemoRun(client, user.id, domain.id, pack);
        // A month without visitors leaves a notice that the proof runs out, and a demo visitor cannot put it away.
        await client.notification.deleteMany({ where: { userId: user.id } });
      },
      { maxWait: 10_000, timeout: 30_000 },
    );
  }
  return { id: user.id, email: user.email ?? DEMO_EMAIL, name: user.name ?? "Demo" };
}
