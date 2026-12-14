// Where a visitor came from: worked out from the address they landed on and the page that sent them
// (owner request of 14 December 2026).
//
// One landing gives one origin: the channel (Google Ads, Google search, another site, ...), the source,
// the medium, and the campaign and search term of an advertisement when the address carries them
// (utm_source, utm_medium, utm_campaign, utm_term, or the click id Google Ads adds). Nothing here
// follows anybody: no visitor, no address of a visitor and no identifier goes in or comes out.
//
//   originOf()        the origin of one landing
//   landingPage()     the public page a landing is counted under, or null for a page that is not counted
//   measuredPage()    may this page be reported to Google Analytics, once a visitor agreed?
//   isVisitRequest()  is this request a person opening a page, and not a program or a page fetched ahead?
//   encodeOrigin()    an origin as one short text (a form field, the hmw_origin cookie), and back
//
// The server uses it for the counters (src/lib/visit-log.ts) and for the origin of a new account
// (src/lib/signup-origin.ts); the browser uses it for the hmw_origin cookie of a visitor who agreed to
// it (src/components/consent.tsx). What comes in is input: every value is cut and cleaned here.
//
// No imports on purpose: unit tests load this file directly (tests/unit/visitor-origin.test.mjs).

/** In the order the pages show them: paid first, then the unpaid ways in. */
export const ORIGIN_CHANNELS = ["google_ads", "paid", "google_organic", "search", "ai", "social", "email", "referral", "direct"] as const;
export type OriginChannel = (typeof ORIGIN_CHANNELS)[number];

export type Origin = {
  channel: OriginChannel;
  /** "google", "bing", "linkedin", the host of another site, or "(direct)". */
  source: string;
  /** "cpc", "organic", "referral", "email", "social" or "(none)". */
  medium: string;
  /** utm_campaign, or "". */
  campaign: string;
  /** utm_term: the search term of an advertisement, or "". */
  term: string;
};

/** The longest value of each field, as the database columns are (prisma/schema.prisma). */
export const ORIGIN_LIMITS = { source: 64, medium: 32, campaign: 96, term: 96, landing: 128 } as const;

const DIRECT: Origin = { channel: "direct", source: "(direct)", medium: "(none)", campaign: "", term: "" };

type Params = { get(name: string): string | null };

/** Lower case, one line, no control characters, cut to `max` characters. */
function clean(value: unknown, max: number): string {
  if (typeof value !== "string") return "";
  let text = "";
  for (const char of value.normalize("NFKC")) {
    const code = char.codePointAt(0) ?? 0;
    text += code <= 32 || (code >= 127 && code <= 159) || code === 0x2028 || code === 0x2029 ? " " : char;
  }
  return Array.from(text.replace(/ +/g, " ").trim().toLowerCase()).slice(0, max).join("");
}

const filled = (params: Params, name: string) => (params.get(name) ?? "").trim() !== "";

/** The click ids Google Ads adds to the address of a landing page. */
const GOOGLE_CLICK_IDS = ["gclid", "gbraid", "wbraid"];
const CAMPAIGN_PARAMS = ["utm_source", "utm_medium", "utm_campaign", ...GOOGLE_CLICK_IDS, "msclkid"];

/** Does the address say itself where the visitor came from (a tagged link or an advertisement click)? */
export function hasCampaignParams(params: Params): boolean {
  return CAMPAIGN_PARAMS.some((name) => filled(params, name));
}

const PAID_MEDIUM = /^(cpc|ppc|paid|paid[-_ ]?search|sea|sem|ads?|cpm|display|banner|paid[-_ ]?social|affiliate)$/;
const GOOGLE_NAME = /^(google|adwords|googleads|google[-_ ]?ads)$/;
const SOCIAL_NAME = /^(facebook|fb|instagram|ig|linkedin|twitter|x|reddit|youtube|tiktok|pinterest|threads|bluesky|mastodon|telegram|whatsapp)(\.com)?$/;

function taggedChannel(source: string, medium: string): OriginChannel {
  if (PAID_MEDIUM.test(medium)) return GOOGLE_NAME.test(source) ? "google_ads" : "paid";
  if (/^(e-?mail|newsletter|mail)$/.test(medium) || /^(newsletter|mailing|e-?mail)$/.test(source)) return "email";
  if (/^(social|social[-_ ]?media|sm)$/.test(medium) || SOCIAL_NAME.test(source)) return "social";
  if (medium === "organic") return GOOGLE_NAME.test(source) ? "google_organic" : "search";
  return "referral";
}

// Hosts by what they are. A host matches itself and its subdomains ("l.facebook.com"). The first list that
// matches wins, so the mail and assistant pages of a search engine come before the engine itself.
const MAIL_HOSTS: [string, string][] = [
  ["mail.google.com", "gmail"],
  ["outlook.live.com", "outlook"],
  ["outlook.office.com", "outlook"],
  ["outlook.office365.com", "outlook"],
  ["mail.yahoo.com", "yahoo mail"],
  ["mail.proton.me", "proton mail"],
];
const AI_HOSTS: [string, string][] = [
  ["chatgpt.com", "chatgpt"],
  ["chat.openai.com", "chatgpt"],
  ["perplexity.ai", "perplexity"],
  ["claude.ai", "claude"],
  ["gemini.google.com", "gemini"],
  ["copilot.microsoft.com", "copilot"],
  ["chat.mistral.ai", "mistral"],
  ["grok.com", "grok"],
  ["chat.deepseek.com", "deepseek"],
  ["phind.com", "phind"],
  ["you.com", "you.com"],
  ["meta.ai", "meta ai"],
];
const SEARCH_HOSTS: [string, string][] = [
  ["bing.com", "bing"],
  ["duckduckgo.com", "duckduckgo"],
  ["yahoo.com", "yahoo"],
  ["ecosia.org", "ecosia"],
  ["startpage.com", "startpage"],
  ["qwant.com", "qwant"],
  ["search.brave.com", "brave"],
  ["yandex.com", "yandex"],
  ["yandex.ru", "yandex"],
  ["baidu.com", "baidu"],
  ["kagi.com", "kagi"],
];
const SOCIAL_HOSTS: [string, string][] = [
  ["facebook.com", "facebook"],
  ["instagram.com", "instagram"],
  ["linkedin.com", "linkedin"],
  ["lnkd.in", "linkedin"],
  ["t.co", "x"],
  ["twitter.com", "x"],
  ["x.com", "x"],
  ["reddit.com", "reddit"],
  ["youtube.com", "youtube"],
  ["tiktok.com", "tiktok"],
  ["pinterest.com", "pinterest"],
  ["threads.net", "threads"],
  ["threads.com", "threads"],
  ["bsky.app", "bluesky"],
  ["news.ycombinator.com", "hacker news"],
  ["t.me", "telegram"],
  ["web.telegram.org", "telegram"],
  ["web.whatsapp.com", "whatsapp"],
];
// The app of a phone names itself instead of a site ("android-app://com.google.android.gm/").
const ANDROID_APPS: Record<string, Origin> = {
  "com.google.android.googlequicksearchbox": { channel: "google_organic", source: "google", medium: "organic", campaign: "", term: "" },
  "com.google.android.gm": { channel: "email", source: "gmail", medium: "email", campaign: "", term: "" },
  "com.linkedin.android": { channel: "social", source: "linkedin", medium: "social", campaign: "", term: "" },
  "com.facebook.katana": { channel: "social", source: "facebook", medium: "social", campaign: "", term: "" },
  "com.instagram.android": { channel: "social", source: "instagram", medium: "social", campaign: "", term: "" },
  "com.reddit.frontpage": { channel: "social", source: "reddit", medium: "social", campaign: "", term: "" },
  "org.telegram.messenger": { channel: "social", source: "telegram", medium: "social", campaign: "", term: "" },
};

const sameOrUnder = (host: string, domain: string) => host === domain || host.endsWith(`.${domain}`);
const named = (host: string, list: [string, string][]) => list.find(([domain]) => sameOrUnder(host, domain))?.[1] ?? null;

/** A host as it is compared: lower case, without "www." and without a port. */
function bareHost(host: string): string {
  return host.trim().toLowerCase().replace(/:\d+$/, "").replace(/^www\./, "");
}

/** The host of the page that sent the visitor, or null without one. */
function referrerHost(referrer: string | null | undefined): string | null {
  if (!referrer) return null;
  try {
    const url = new URL(referrer);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    return bareHost(url.hostname) || null;
  } catch {
    return null;
  }
}

/** Did the visitor come from a page of our own site? Then this page is not where the visit began. */
export function isInternalReferrer(referrer: string | null | undefined, ownHosts: readonly string[]): boolean {
  const host = referrerHost(referrer);
  return host !== null && ownHosts.some((own) => bareHost(own) === host);
}

function fromReferrer(referrer: string | null | undefined, ownHosts: readonly string[]): Origin {
  if (typeof referrer === "string" && referrer.startsWith("android-app://")) {
    const app = clean(referrer.slice("android-app://".length).split("/")[0], ORIGIN_LIMITS.source);
    if (!app) return DIRECT;
    return ANDROID_APPS[app] ?? { channel: "referral", source: app, medium: "referral", campaign: "", term: "" };
  }
  const host = referrerHost(referrer);
  if (!host || ownHosts.some((own) => bareHost(own) === host)) return DIRECT;
  const of = (channel: OriginChannel, source: string, medium: string): Origin => ({ channel, source, medium, campaign: "", term: "" });

  const mail = named(host, MAIL_HOSTS);
  if (mail) return of("email", mail, "email");
  const assistant = named(host, AI_HOSTS);
  if (assistant) return of("ai", assistant, "referral");
  // Google search in every country: google.com, google.nl, google.co.uk, google.com.br.
  if (/^google\.[a-z]{2,3}(\.[a-z]{2})?$/.test(host)) return of("google_organic", "google", "organic");
  const engine = named(host, SEARCH_HOSTS);
  if (engine) return of("search", engine, "organic");
  const social = named(host, SOCIAL_HOSTS);
  if (social) return of("social", social, "social");
  return of("referral", clean(host, ORIGIN_LIMITS.source), "referral");
}

/**
 * The origin of one landing. `params` is the query of the address the visitor opened, `referrer` the page
 * that sent them (the Referer header, or document.referrer), `ownHosts` the hosts of our own site.
 * What the address says itself wins over the referrer: an advertisement click arrives from google.com too.
 */
export function originOf(input: { params: Params; referrer: string | null | undefined; ownHosts: readonly string[] }): Origin {
  const { params } = input;
  const source = clean(params.get("utm_source"), ORIGIN_LIMITS.source);
  const medium = clean(params.get("utm_medium"), ORIGIN_LIMITS.medium);
  const campaign = clean(params.get("utm_campaign"), ORIGIN_LIMITS.campaign);
  const term = clean(params.get("utm_term"), ORIGIN_LIMITS.term);
  if (GOOGLE_CLICK_IDS.some((name) => filled(params, name))) {
    return { channel: "google_ads", source: source || "google", medium: medium || "cpc", campaign, term };
  }
  if (filled(params, "msclkid")) return { channel: "paid", source: source || "bing", medium: medium || "cpc", campaign, term };
  if (source || medium || campaign) {
    return { channel: taggedChannel(source, medium), source: source || "(not set)", medium: medium || "(not set)", campaign, term };
  }
  return fromReferrer(input.referrer, input.ownHosts);
}

// The public pages a landing is counted under. Anything else is not counted and never stored: the portal,
// the console, and above all the addresses that carry a secret (a delivery link, a sign-in link).
const COUNTED_PAGES = [
  /^\/$/,
  /^\/guides$/,
  /^\/guides\/[a-z0-9-]{1,80}$/,
  /^\/sample-report$/,
  /^\/login$/,
  /^\/legal$/,
  /^\/legal\/[a-z-]{1,40}$/,
  /^\/abuse$/,
  /^\/intel$/,
  /^\/referral$/,
];

/**
 * The page a landing is counted under: the path of a public page, with its language in front when the
 * address had one ("/nl", "/nl/guides/<slug>"). Null for every other page, which is not counted.
 */
export function landingPage(pathname: unknown): string | null {
  if (typeof pathname !== "string" || pathname.length === 0 || pathname.length > ORIGIN_LIMITS.landing) return null;
  const path = pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
  const prefix = /^\/[a-z]{2}(?=\/|$)/.exec(path)?.[0] ?? "";
  const rest = prefix ? path.slice(prefix.length) || "/" : path;
  return COUNTED_PAGES.some((page) => page.test(rest)) ? path || "/" : null;
}

/**
 * May this page be measured with Google Analytics, and does it ask the question about cookies? The public
 * pages only, and not the sign-in page: the portal, the console and every address with a secret in it (a
 * delivery link, a sign-in link) are never reported to Google, whatever the visitor answered.
 */
export function measuredPage(pathname: string): boolean {
  const page = landingPage(pathname);
  return page !== null && !/(^|\/)login$/.test(page);
}

const PROGRAM = /bot|crawl|spider|slurp|headless|lighthouse|pagespeed|monitor|uptime|curl|wget|python|http-?client|scrapy|phantom|preview|facebookexternalhit|whatsapp|telegram|discord|slack|embedly|validator|scan|fetch|go-http|java\/|okhttp|axios|node/i;

/**
 * Is this request a person opening a page? A browser says so itself (Sec-Fetch-Mode "navigate" for a
 * document). A page the browser fetches ahead of a click is not a visit, and neither is a program that
 * names itself. The router of the site asks for its pages with fetch(), which a browser marks "cors"
 * and "empty": those are not documents, so a visitor who walks on inside the site is not counted again.
 * Whoever lies about all of this is counted: these are counts for marketing, not a measurement anything
 * is billed on.
 */
export function isVisitRequest(request: {
  mode: string | null;
  dest: string | null;
  /** Sec-Purpose, Purpose and X-Moz together. */
  purpose: string;
  userAgent: string | null;
}): boolean {
  if (request.mode !== "navigate" || request.dest !== "document") return false;
  if (/prefetch|prerender/i.test(request.purpose)) return false;
  const agent = request.userAgent ?? "";
  return agent.length >= 20 && !PROGRAM.test(agent);
}

/** What makes two landings the same counter: the origin and the page, as one text to hash. */
export function originKey(origin: Origin, landing: string): string {
  return JSON.stringify([origin.channel, origin.source, origin.medium, origin.campaign, origin.term, landing]);
}

/** An origin and its landing page as one short text: a hidden form field, or the value of the hmw_origin cookie. */
export function encodeOrigin(origin: Origin, landing: string | null): string {
  const text = new URLSearchParams({ c: origin.channel, s: origin.source, m: origin.medium });
  if (origin.campaign) text.set("n", origin.campaign);
  if (origin.term) text.set("t", origin.term);
  if (landing) text.set("l", landing);
  return text.toString();
}

/**
 * Reads what encodeOrigin wrote. The text comes back from a browser, so it is input: an unknown channel
 * means no origin, every value is cleaned and cut again, and the landing page must be one we count.
 */
export function decodeOrigin(text: unknown): { origin: Origin; landing: string } | null {
  if (typeof text !== "string" || text.length === 0 || text.length > 1024) return null;
  let params: URLSearchParams;
  try {
    params = new URLSearchParams(text);
  } catch {
    return null;
  }
  const channel = ORIGIN_CHANNELS.find((value) => value === params.get("c"));
  if (!channel) return null;
  const source = clean(params.get("s"), ORIGIN_LIMITS.source);
  const medium = clean(params.get("m"), ORIGIN_LIMITS.medium);
  if (!source || !medium) return null;
  return {
    origin: { channel, source, medium, campaign: clean(params.get("n"), ORIGIN_LIMITS.campaign), term: clean(params.get("t"), ORIGIN_LIMITS.term) },
    landing: landingPage(params.get("l")) ?? "",
  };
}
