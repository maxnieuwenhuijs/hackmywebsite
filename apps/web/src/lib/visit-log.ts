import { createHash } from "node:crypto";
import { headers } from "next/headers";
import { after } from "next/server";
import { isLocale } from "@/i18n/config";
import { prisma } from "@/lib/db";
import { SITE_URL } from "@/lib/site";
import { isInternalReferrer, isVisitRequest, landingPage, originKey, originOf, type Origin } from "@/lib/visitor-origin";

// Counts where visitors come from (owner request of 14 December 2026): the figures of /admin/origins and
// /admin/analytics.
//
// The root layout calls countLanding() for every page it renders. A request counts when a person opens a
// public page from outside the site: it adds one to the counter of that day, origin and page (VisitDay).
// Nothing about the visitor is kept: no address, no browser, no cookie, no identifier. So the counters say
// how many came from where, and a visitor who comes twice is two visits.
//
// The count is written after the page has been sent, and a count that fails is lost quietly: a page is
// worth more than a number.

/** One day holds at most this many counters. Past it, new origins of that day are folded into one row per channel. */
const MAX_COUNTERS_PER_DAY = 2000;

/** The hosts that are our own site: the one this request asked for, and the public one. */
export function ownHostsOf(bag: { get(name: string): string | null }): string[] {
  return [bag.get("x-forwarded-host") ?? "", bag.get("host") ?? "", new URL(SITE_URL).host].filter(Boolean);
}

/** The address the visitor asked for, as the proxy wrote it down (src/proxy.ts): the path and the query. */
export function askedAddress(bag: { get(name: string): string | null }): { pathname: string; query: string } {
  const address = bag.get("x-hmw-path") ?? "";
  const at = address.indexOf("?");
  return at < 0 ? { pathname: address, query: "" } : { pathname: address.slice(0, at), query: address.slice(at + 1) };
}

/** The public page of an address, or null: a page that is not counted, or a language in front that does not exist. */
export function countedPage(pathname: string): string | null {
  const page = landingPage(pathname);
  if (!page) return null;
  // No public page has a name of two letters, so two letters in front are a language, or nothing we know.
  const prefix = /^\/([a-z]{2})(?=\/|$)/.exec(page)?.[1];
  return prefix && !isLocale(prefix) ? null : page;
}

/** For the root layout. Counts this request when it is a landing. Never throws and never delays the page. */
export async function countLanding(): Promise<void> {
  try {
    const bag = await headers();
    const visit = isVisitRequest({
      mode: bag.get("sec-fetch-mode"),
      dest: bag.get("sec-fetch-dest"),
      purpose: `${bag.get("sec-purpose") ?? ""} ${bag.get("purpose") ?? ""} ${bag.get("x-moz") ?? ""}`,
      userAgent: bag.get("user-agent"),
    });
    if (!visit) return;
    const { pathname, query } = askedAddress(bag);
    const landing = countedPage(pathname);
    if (!landing) return;
    const hosts = ownHostsOf(bag);
    const referrer = bag.get("referer");
    // A page opened from another page of ours is not where the visit began.
    if (isInternalReferrer(referrer, hosts)) return;
    const origin = originOf({ params: new URLSearchParams(query), referrer, ownHosts: hosts });
    after(() => addVisit(origin, landing).catch(() => undefined));
  } catch {
    // Outside a request: nothing to count.
  }
}

/** The day a moment falls on, in UTC, as the DATE column keeps it. */
export function dayOf(moment: Date): Date {
  return new Date(Date.UTC(moment.getUTCFullYear(), moment.getUTCMonth(), moment.getUTCDate()));
}

/** One more visit for this origin and page today. */
export async function addVisit(origin: Origin, landing: string, now: Date = new Date()): Promise<void> {
  const day = dayOf(now);
  const bump = async (counter: Origin, page: string): Promise<void> => {
    const keyHash = createHash("sha256").update(originKey(counter, page)).digest("hex");
    const known = await prisma.visitDay.updateMany({ where: { day, keyHash }, data: { visits: { increment: 1 } } });
    if (known.count > 0) return;
    try {
      await prisma.visitDay.create({ data: { day, keyHash, ...counter, landing: page, visits: 1 } });
    } catch {
      // Two first visits at once: the other one made the row.
      await prisma.visitDay.updateMany({ where: { day, keyHash }, data: { visits: { increment: 1 } } });
    }
  };
  const keyHash = createHash("sha256").update(originKey(origin, landing)).digest("hex");
  const exists = await prisma.visitDay.count({ where: { day, keyHash } });
  // Somebody who invents a new campaign name for every request fills one row a day, not the table.
  if (exists === 0 && (await prisma.visitDay.count({ where: { day } })) >= MAX_COUNTERS_PER_DAY) {
    await bump({ channel: origin.channel, source: "(other)", medium: "(other)", campaign: "", term: "" }, "(other)");
    return;
  }
  await bump(origin, landing);
}
