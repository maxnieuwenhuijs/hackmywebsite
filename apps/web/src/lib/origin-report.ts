import { prisma } from "@/lib/db";
import { dayOf } from "@/lib/visit-log";
import { ORIGIN_CHANNELS, type OriginChannel } from "@/lib/visitor-origin";

// The figures of /admin/origins and /admin/analytics: where visits came from (VisitDay, src/lib/visit-log.ts)
// and what became of them (UserOrigin, src/lib/signup-origin.ts, with the payments of those accounts).
//
// Two things to keep in mind when reading them, and the pages say both:
//   - a visit is a landing, not a person: nobody is recognised, so a visitor who comes twice is two visits;
//   - the origin of an account is known only when it reached the sign-in page (see signup-origin.ts). The
//     accounts without one are the row "not known", so the columns always add up to all new accounts.

export const REPORT_PERIODS = [7, 30, 90] as const;
export type ReportPeriod = (typeof REPORT_PERIODS)[number];

/** The period of ?days=, or 30 days for anything else. */
export function periodFrom(value: string | undefined): ReportPeriod {
  return REPORT_PERIODS.find((days) => String(days) === value) ?? 30;
}

const DAY_MS = 24 * 60 * 60 * 1000;

export type Figures = { visits: number; accounts: number; customers: number; paidCents: number };
const nothing = (): Figures => ({ visits: 0, accounts: 0, customers: 0, paidCents: 0 });

/** A new account of the period with a known origin, and what it paid so far. */
export type OriginAccount = {
  userId: string;
  email: string | null;
  since: Date;
  channel: string;
  source: string;
  medium: string;
  campaign: string;
  term: string;
  landing: string;
  paidCents: number;
};

/** The first day of a period that ends today (UTC), and every day in it as "YYYY-MM-DD". */
function periodDays(days: ReportPeriod, now: Date): { since: Date; keys: string[] } {
  const since = dayOf(new Date(now.getTime() - (days - 1) * DAY_MS));
  const keys = Array.from({ length: days }, (_, index) => new Date(since.getTime() + index * DAY_MS).toISOString().slice(0, 10));
  return { since, keys };
}

async function accountsSince(since: Date): Promise<OriginAccount[]> {
  const rows = await prisma.userOrigin.findMany({
    where: { createdAt: { gte: since } },
    orderBy: { createdAt: "desc" },
    take: 5000,
    include: { user: { select: { email: true, payments: { where: { status: "PAID" }, select: { amountCents: true } } } } },
  });
  return rows.map((row) => ({
    userId: row.userId,
    email: row.user.email,
    since: row.createdAt,
    channel: row.channel,
    source: row.source,
    medium: row.medium,
    campaign: row.campaign,
    term: row.term,
    landing: row.landing,
    paidCents: row.user.payments.reduce((sum, payment) => sum + payment.amountCents, 0),
  }));
}

function addAccount(figures: Figures, account: OriginAccount): void {
  figures.accounts += 1;
  if (account.paidCents > 0) figures.customers += 1;
  figures.paidCents += account.paidCents;
}

export type ChannelRow = Figures & { channel: OriginChannel | "unknown" };
export type SourceRow = Figures & { channel: string; source: string; medium: string; campaign: string };

export async function originReport(days: ReportPeriod, now: Date = new Date()) {
  const { since, keys } = periodDays(days, now);
  const inPeriod = { day: { gte: since } };
  const [byChannel, bySource, byLanding, byDay, accounts, newAccounts, paying] = await Promise.all([
    prisma.visitDay.groupBy({ by: ["channel"], where: inPeriod, _sum: { visits: true } }),
    prisma.visitDay.groupBy({
      by: ["channel", "source", "medium", "campaign"],
      where: inPeriod,
      _sum: { visits: true },
      orderBy: { _sum: { visits: "desc" } },
      take: 40,
    }),
    prisma.visitDay.groupBy({ by: ["landing"], where: inPeriod, _sum: { visits: true }, orderBy: { _sum: { visits: "desc" } }, take: 15 }),
    prisma.visitDay.groupBy({ by: ["day"], where: inPeriod, _sum: { visits: true } }),
    accountsSince(since),
    prisma.user.count({ where: { createdAt: { gte: since } } }),
    // Every new account of the period that paid, with or without a known origin.
    prisma.payment.groupBy({ by: ["userId"], where: { status: "PAID", user: { createdAt: { gte: since } } }, _sum: { amountCents: true } }),
  ]);

  const channels = new Map<string, ChannelRow>(ORIGIN_CHANNELS.map((channel) => [channel, { channel, ...nothing() }]));
  for (const row of byChannel) {
    const known = channels.get(row.channel);
    if (known) known.visits = row._sum.visits ?? 0;
  }
  const sourceKey = (row: { channel: string; source: string; medium: string; campaign: string }) => JSON.stringify([row.channel, row.source, row.medium, row.campaign]);
  const sources = new Map<string, SourceRow>(
    bySource.map((row) => [sourceKey(row), { channel: row.channel, source: row.source, medium: row.medium, campaign: row.campaign, ...nothing(), visits: row._sum.visits ?? 0 }]),
  );
  const known = nothing();
  for (const account of accounts) {
    addAccount(known, account);
    const channel = channels.get(account.channel);
    if (channel) addAccount(channel, account);
    // An origin outside the forty with the most visits still shows its accounts.
    const key = sourceKey(account);
    const source = sources.get(key) ?? { channel: account.channel, source: account.source, medium: account.medium, campaign: account.campaign, ...nothing() };
    addAccount(source, account);
    sources.set(key, source);
  }

  const visits = byChannel.reduce((sum, row) => sum + (row._sum.visits ?? 0), 0);
  const customers = paying.length;
  const paidCents = paying.reduce((sum, row) => sum + (row._sum.amountCents ?? 0), 0);
  // What is left after the accounts with a known origin: never below zero, whatever the two counts say.
  const unknown: ChannelRow = {
    channel: "unknown",
    visits: 0,
    accounts: Math.max(0, newAccounts - known.accounts),
    customers: Math.max(0, customers - known.customers),
    paidCents: Math.max(0, paidCents - known.paidCents),
  };

  const perDay = new Map(byDay.map((row) => [row.day.toISOString().slice(0, 10), row._sum.visits ?? 0]));
  return {
    days,
    since,
    totals: { visits, accounts: newAccounts, withOrigin: known.accounts, customers, paidCents },
    channels: [...channels.values(), unknown],
    sources: [...sources.values()].sort((left, right) => right.visits - left.visits || right.accounts - left.accounts),
    landings: byLanding.map((row) => ({ landing: row.landing, visits: row._sum.visits ?? 0 })),
    daily: keys.map((day) => ({ day, values: [perDay.get(day) ?? 0] })),
    recent: accounts.slice(0, 20),
  };
}

const GOOGLE_CHANNELS: OriginChannel[] = ["google_ads", "google_organic"];

export type CampaignRow = Figures & { campaign: string };
export type TermRow = Figures & { campaign: string; term: string };

/** What Google sends: its advertisements and its search results, per day, campaign, search term and first page. */
export async function googleReport(days: ReportPeriod, now: Date = new Date()) {
  const { since, keys } = periodDays(days, now);
  const ads = { day: { gte: since }, channel: "google_ads" };
  const organic = { day: { gte: since }, channel: "google_organic" };
  const [byDay, byCampaign, byTerm, byLanding, allAccounts] = await Promise.all([
    prisma.visitDay.groupBy({ by: ["day", "channel"], where: { day: { gte: since }, channel: { in: GOOGLE_CHANNELS } }, _sum: { visits: true } }),
    prisma.visitDay.groupBy({ by: ["campaign"], where: ads, _sum: { visits: true }, orderBy: { _sum: { visits: "desc" } }, take: 40 }),
    prisma.visitDay.groupBy({ by: ["campaign", "term"], where: ads, _sum: { visits: true }, orderBy: { _sum: { visits: "desc" } }, take: 60 }),
    prisma.visitDay.groupBy({ by: ["landing"], where: organic, _sum: { visits: true }, orderBy: { _sum: { visits: "desc" } }, take: 15 }),
    accountsSince(since),
  ]);

  const totals = { ads: nothing(), organic: nothing() };
  const perDay = new Map<string, [number, number]>(keys.map((day) => [day, [0, 0]]));
  for (const row of byDay) {
    const count = row._sum.visits ?? 0;
    const slot = row.channel === "google_ads" ? 0 : 1;
    (slot === 0 ? totals.ads : totals.organic).visits += count;
    const day = perDay.get(row.day.toISOString().slice(0, 10));
    if (day) day[slot] += count;
  }

  const campaigns = new Map<string, CampaignRow>(byCampaign.map((row) => [row.campaign, { campaign: row.campaign, ...nothing(), visits: row._sum.visits ?? 0 }]));
  const termKey = (row: { campaign: string; term: string }) => JSON.stringify([row.campaign, row.term]);
  const terms = new Map<string, TermRow>(byTerm.map((row) => [termKey(row), { campaign: row.campaign, term: row.term, ...nothing(), visits: row._sum.visits ?? 0 }]));
  const landings = new Map<string, Figures & { landing: string }>(byLanding.map((row) => [row.landing, { landing: row.landing, ...nothing(), visits: row._sum.visits ?? 0 }]));

  for (const account of allAccounts) {
    if (account.channel === "google_ads") {
      addAccount(totals.ads, account);
      const campaign = campaigns.get(account.campaign) ?? { campaign: account.campaign, ...nothing() };
      addAccount(campaign, account);
      campaigns.set(account.campaign, campaign);
      const key = termKey(account);
      const term = terms.get(key) ?? { campaign: account.campaign, term: account.term, ...nothing() };
      addAccount(term, account);
      terms.set(key, term);
    } else if (account.channel === "google_organic") {
      addAccount(totals.organic, account);
      const landing = landings.get(account.landing) ?? { landing: account.landing, ...nothing() };
      addAccount(landing, account);
      landings.set(account.landing, landing);
    }
  }

  const byVisits = <Row extends Figures>(rows: Iterable<Row>) => [...rows].sort((left, right) => right.visits - left.visits || right.accounts - left.accounts);
  return {
    days,
    since,
    totals,
    daily: keys.map((day) => ({ day, values: perDay.get(day) ?? [0, 0] })),
    campaigns: byVisits(campaigns.values()),
    terms: byVisits(terms.values()),
    landings: byVisits(landings.values()),
  };
}
