import { isPublishableRange } from "@/lib/abuse-contact";
import { prisma } from "@/lib/db";
import { rangeText, type ScanSource } from "@/lib/scan-source";

/** Where a customer may be told our scans come from: the active ranges, never a documentation range. */
export async function publishedScanSources(): Promise<ScanSource[]> {
  const pools = await prisma.egressPool.findMany({
    where: { status: "ACTIVE" },
    orderBy: { cidr: "asc" },
    select: { cidr: true, ptr: true },
  });
  return pools.filter((pool) => isPublishableRange(pool.cidr)).map((pool) => ({ range: pool.cidr, name: pool.ptr }));
}

/** The source of one run, from the range it was given. Null for a documentation range: that is not ours. */
export async function scanSourceOf(range: string): Promise<ScanSource | null> {
  if (!isPublishableRange(range)) return null;
  const pool = await prisma.egressPool.findUnique({ where: { cidr: range }, select: { ptr: true } });
  return { range, name: pool?.ptr ?? null };
}

const KEEP_MS = 5 * 60 * 1000;
let kept: { at: number; value: string | null } | undefined;

/**
 * The scanner address the homepage shows on every agent's tag: the first published range, the
 * same one the abuse page lists, written as one address when the range is a single one. Null
 * while nothing is published. Kept for five minutes, so the homepage does not ask the database on
 * every view.
 */
export async function publishedScannerAddress(): Promise<string | null> {
  if (kept && Date.now() - kept.at < KEEP_MS) return kept.value;
  let value: string | null = null;
  try {
    const pools = await prisma.egressPool.findMany({
      where: { status: "ACTIVE" },
      orderBy: { cidr: "asc" },
      select: { cidr: true },
    });
    const first = pools.find((pool) => isPublishableRange(pool.cidr));
    value = first ? rangeText(first.cidr) : null;
  } catch {
    // The homepage renders without the database too: the tag then shows no address.
    value = null;
  }
  kept = { at: Date.now(), value };
  return value;
}

/**
 * Until a range is published, every tag shows this one example address, so the scene still says
 * what it means: all our traffic comes from one known address. It is a documentation address
 * (RFC 5737, TEST-NET-3): never routed and nobody's, so no visitor takes someone else's server for
 * ours. The published range replaces it on its own.
 */
export const EXAMPLE_SCANNER_ADDRESS = "203.0.113.10";

/** What the agents' tags show: the published scanner address, or the example until there is one. */
export async function scannerAddressForTags(): Promise<string> {
  return (await publishedScannerAddress()) ?? EXAMPLE_SCANNER_ADDRESS;
}
