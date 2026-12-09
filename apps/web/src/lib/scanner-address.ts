import { isPublishableRange } from "@/lib/abuse-contact";
import { prisma } from "@/lib/db";

const KEEP_MS = 5 * 60 * 1000;
let kept: { at: number; value: string | null } | undefined;

/**
 * The scanner address the homepage shows on every agent's tag: the first published range, the
 * same one the abuse page lists, written as one address when the range is a single one. Null
 * while nothing is published, so the tag invents nothing. Kept for five minutes, so the homepage
 * does not ask the database on every view.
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
    value = first ? first.cidr.replace(/\/32$/, "") : null;
  } catch {
    // The homepage renders without the database too: the tag then shows no address.
    value = null;
  }
  kept = { at: Date.now(), value };
  return value;
}
