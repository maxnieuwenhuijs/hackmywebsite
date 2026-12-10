// The network side of domain verification: DNS lookups and one very careful
// HTTPS GET. This is the only code in the portal that connects to a host a
// customer named, so it treats that host as hostile:
//
//   - every address is resolved here, checked to be public, and the connection
//     is made to exactly that address (no second lookup that could answer differently).
//     The name servers of the customer's domain are asked under the same rule
//   - HTTPS only, certificate validated, standard port
//   - a redirect is followed only to the same host or its www form, three at most,
//     and every hop is resolved and checked again
//   - the response is cut off at a size limit and the whole exchange at a time limit
//
// Imports are Node built-ins and two sibling files only, so unit tests can load
// this file and run it against local fake servers (tests/unit/verify-net.test.mjs).

import { Resolver } from "node:dns/promises";
import { readFileSync } from "node:fs";
import https from "node:https";
import { isIP } from "node:net";
import { rootCertificates } from "node:tls";
import { isLocalDeployment } from "./dev-flags";
import { MAX_REDIRECTS, blockedAddresses, redirectAllowed, registeredDomain } from "./verification-core";

export type NetConfig = {
  /** Test hook: "ip:port" of the DNS server to ask instead of the system resolver. */
  dnsServers?: string[];
  /** Test hook: ask a domain's own name servers on this port instead of 53. */
  nameServerPort?: number;
  /** Test hook: connect to this port instead of 443. URLs stay port-less. */
  httpsPort?: number;
  /** Test hook: exact non-public addresses that may be connected to. */
  allowAddresses?: string[];
  /** Test hook: one extra certificate authority (PEM file). */
  caFile?: string;
  /** Time limit for one fetch including its redirects. */
  timeoutMs?: number;
  /** Time limit for one DNS query attempt. Two attempts are made. */
  dnsTimeoutMs?: number;
};

export const USER_AGENT = "hackmywebsite-verification/1.0 (+https://hackmywebsite.ai/abuse)";

type Env = Record<string, string | undefined>;

function isLoopback(address: string) {
  return /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(address) || address === "::1";
}

/**
 * Network settings for this process. The overrides exist for the local test stack
 * only: they are read when HMW_TEST_STACK=1 on a local deployment, and even then
 * they can point at loopback addresses only. On a real host this returns {}.
 */
export function netConfigFromEnv(env: Env = process.env): NetConfig {
  if (env.HMW_TEST_STACK !== "1" || !isLocalDeployment(env)) return {};
  const config: NetConfig = {};

  const dns = (env.VERIFY_DNS_SERVER || "").trim();
  const dnsMatch = dns.match(/^(\d{1,3}(?:\.\d{1,3}){3})(?::(\d{1,5}))?$/);
  if (dnsMatch && isLoopback(dnsMatch[1])) config.dnsServers = [dns];

  const port = Number(env.VERIFY_HTTPS_PORT || "");
  if (Number.isInteger(port) && port > 0 && port < 65_536) config.httpsPort = port;

  const allow = (env.VERIFY_ALLOW_ADDRESSES || "")
    .split(",")
    .map((value) => value.trim())
    .filter((value) => isLoopback(value));
  if (allow.length) config.allowAddresses = allow;

  const caFile = (env.VERIFY_CA_FILE || "").trim();
  if (caFile) config.caFile = caFile;
  return config;
}

/** True when any test override is active. Used by the test suite to know the stack is wired. */
export function testHooksActive(config: NetConfig): boolean {
  return Boolean(config.dnsServers || config.nameServerPort || config.httpsPort || config.allowAddresses || config.caFile);
}

// ---------------------------------------------------------------------- DNS

function resolverFor(config: NetConfig) {
  const resolver = new Resolver({ timeout: config.dnsTimeoutMs ?? 3000, tries: 2 });
  if (config.dnsServers?.length) resolver.setServers(config.dnsServers);
  return resolver;
}

function errorCode(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" ? code : "EUNKNOWN";
}

/** "This name has no such record" is an answer. Everything else is a failed lookup. */
const NO_RECORD = new Set(["ENOTFOUND", "ENODATA"]);

export type TxtLookup =
  /** nameServers: the domain's own name servers that had a record. Left out when none of them did. */
  | { ok: true; records: string[][]; nameServers?: string[] }
  | { ok: false; transient: true; code: string; detail: string };

/**
 * The TXT records of a name: what our resolver says, and what the domain's own name servers have.
 *
 * Our resolver alone is too slow. Once it has heard that a name does not exist it keeps saying so, often
 * for half an hour. A customer who pressed "Check now" just before the record was there would wait that
 * long. The domain's own name servers know a record as soon as it is saved.
 *
 * They can only add records. When they have none, or do not answer, our resolver decides.
 */
export async function lookupTxt(name: string, config: NetConfig = {}): Promise<TxtLookup> {
  const [own, resolved] = await Promise.all([within(NAME_SERVERS_TIMEOUT_MS, txtAtNameServers(name, config), NOT_THERE), txtAtResolver(name, config)]);
  if (own.records.length === 0) return resolved;
  const all = [...own.records, ...(resolved.ok ? resolved.records : [])];
  return { ok: true, records: [...new Map(all.map((record) => [record.join(""), record])).values()], nameServers: own.nameServers };
}

// How many of a domain's name servers are asked, and how long that may take in all.
const NAME_SERVERS_ASKED = 4;
const NAME_SERVERS_TIMEOUT_MS = 4000;

type AtNameServers = { records: string[][]; nameServers: string[] };
const NOT_THERE: AtNameServers = { records: [], nameServers: [] };

/** What the name servers of the domain have. A part of the domain that has name servers of its own is left to our resolver. */
async function txtAtNameServers(name: string, config: NetConfig): Promise<AtNameServers> {
  const domain = registeredDomain(name);
  if (!domain) return NOT_THERE;
  const resolver = resolverFor(config);
  try {
    const [servers, alias] = await Promise.all([resolver.resolveNs(domain), isAlias(domain, resolver)]);
    // An alias leads to the name servers of another domain, and those have no say about this one.
    if (alias) return NOT_THERE;
    const asked = servers.slice(0, NAME_SERVERS_ASKED);
    const answers = await Promise.all(asked.map((server) => txtAtNameServer(name, server, resolver, config)));
    return { records: answers.flat(), nameServers: asked.filter((_, index) => answers[index].length > 0) };
  } catch {
    return NOT_THERE;
  }
}

/** What one name server has. It is asked over IPv4, because our server has no IPv6, and only at a public address. */
async function txtAtNameServer(name: string, server: string, resolver: Resolver, config: NetConfig): Promise<string[][]> {
  try {
    const address = (await resolver.resolve4(server)).find((entry) => blockedAddresses([entry], config.allowAddresses).length === 0);
    if (!address) return [];
    const direct = new Resolver({ timeout: config.dnsTimeoutMs ?? 2000, tries: 1 });
    direct.setServers([`${address}:${config.nameServerPort ?? 53}`]);
    return await direct.resolveTxt(name);
  } catch {
    return [];
  }
}

/** True when the name is an alias (CNAME) of another one, and also when that could not be found out. */
async function isAlias(name: string, resolver: Resolver): Promise<boolean> {
  try {
    await resolver.resolveCname(name);
    return true;
  } catch (error) {
    return !NO_RECORD.has(errorCode(error));
  }
}

/** The result of the work, or the other value when the work takes too long. */
async function within<T>(ms: number, work: Promise<T>, otherwise: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<T>((resolve) => {
    timer = setTimeout(() => resolve(otherwise), ms);
  });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

async function txtAtResolver(name: string, config: NetConfig): Promise<TxtLookup> {
  try {
    return { ok: true, records: await resolverFor(config).resolveTxt(name) };
  } catch (error) {
    const code = errorCode(error);
    if (NO_RECORD.has(code)) return { ok: true, records: [] };
    return { ok: false, transient: true, code, detail: `The TXT lookup for ${name} failed (${code}).` };
  }
}

export type AddressLookup =
  | { ok: true; addresses: string[] }
  | { ok: false; transient: boolean; kind: "lookup-failed" | "blocked-address"; detail: string; addresses: string[] };

/**
 * Every A and AAAA address of a host, provided all of them are public.
 * An empty list is a valid answer: the name has no address.
 * If one address family cannot be looked up we do not guess: the lookup failed.
 */
export async function resolvePublic(host: string, config: NetConfig = {}): Promise<AddressLookup> {
  const resolver = resolverFor(config);
  const [v4, v6] = await Promise.allSettled([resolver.resolve4(host), resolver.resolve6(host)]);
  const addresses: string[] = [];
  for (const [family, result] of [["A", v4], ["AAAA", v6]] as const) {
    if (result.status === "fulfilled") {
      addresses.push(...result.value);
      continue;
    }
    const code = errorCode(result.reason);
    if (!NO_RECORD.has(code)) {
      return { ok: false, transient: true, kind: "lookup-failed", detail: `The ${family} lookup for ${host} failed (${code}).`, addresses };
    }
  }
  const blocked = blockedAddresses(addresses, config.allowAddresses);
  if (blocked.length) {
    return {
      ok: false,
      transient: false,
      kind: "blocked-address",
      detail: `${host} resolves to ${blocked.join(", ")}, which is not a public address.`,
      addresses,
    };
  }
  return { ok: true, addresses };
}

// -------------------------------------------------------------------- HTTPS

export type Hop = { url: string; status: number; address: string };

export type FetchFailureKind =
  | "no-address"
  | "blocked-address"
  | "lookup-failed"
  | "connect"
  | "tls"
  | "timeout"
  | "redirect";

/** Why a redirect was not followed. Present on a failure of kind "redirect". */
export type RedirectProblem = "other-host" | "insecure" | "too-many" | "unreadable";

export type FetchResult =
  | { ok: true; status: number; body: string; truncated: boolean; finalUrl: string; address: string; contentType: string | null; hops: Hop[] }
  | { ok: false; transient: boolean; kind: FetchFailureKind; detail: string; hops: Hop[]; redirect?: RedirectProblem };

type Single =
  | { ok: true; status: number; location: string | null; contentType: string | null; body: string; truncated: boolean }
  | { ok: false; transient: boolean; kind: "connect" | "tls" | "timeout"; detail: string };

const TLS_ERRORS = /CERT|SSL|TLS|EPROTO|SELF_SIGNED|UNABLE_TO|ALTNAME|HOSTNAME_MISMATCH/i;

let cachedCa: { file: string; pem: string } | null = null;

function extraAuthority(config: NetConfig): string[] | undefined {
  if (!config.caFile) return undefined;
  try {
    // Read every time: the test authority is recreated whenever the fake site restarts.
    const pem = readFileSync(config.caFile, "utf8");
    cachedCa = { file: config.caFile, pem };
  } catch {
    if (cachedCa?.file !== config.caFile) return undefined;
  }
  return cachedCa ? [...rootCertificates, cachedCa.pem] : undefined;
}

function requestOnce(input: { url: URL; address: string; maxBytes: number; deadline: number; config: NetConfig }): Promise<Single> {
  return new Promise((resolve) => {
    const remaining = input.deadline - Date.now();
    if (remaining <= 0) return resolve({ ok: false, transient: true, kind: "timeout", detail: "The time limit was reached." });

    let settled = false;
    const family = isIP(input.address);
    const finish = (result: Single) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      request.destroy();
      resolve(result);
    };

    const request = https.request(
      {
        host: input.url.hostname,
        servername: input.url.hostname,
        port: input.config.httpsPort ?? 443,
        path: `${input.url.pathname}${input.url.search}`,
        method: "GET",
        agent: false,
        rejectUnauthorized: true,
        ca: extraAuthority(input.config),
        headers: {
          host: input.url.hostname,
          "user-agent": USER_AGENT,
          accept: "text/plain, text/html;q=0.9, */*;q=0.1",
          "accept-encoding": "identity",
          connection: "close",
        },
        // Connect to the address that was checked, whatever the system resolver would say now.
        lookup: (_hostname, options, callback) => {
          const done = callback as (error: Error | null, address: unknown, family?: number) => void;
          if (typeof options === "object" && options !== null && (options as { all?: boolean }).all) done(null, [{ address: input.address, family }]);
          else done(null, input.address, family);
        },
      },
      (response) => {
        const status = response.statusCode || 0;
        const location = typeof response.headers.location === "string" ? response.headers.location : null;
        const contentType = typeof response.headers["content-type"] === "string" ? response.headers["content-type"] : null;
        // The body of a redirect is never read.
        if (status >= 300 && status < 400) {
          return finish({ ok: true, status, location, contentType, body: "", truncated: false });
        }
        const chunks: Buffer[] = [];
        let size = 0;
        response.on("data", (chunk: Buffer) => {
          if (size + chunk.length > input.maxBytes) {
            chunks.push(chunk.subarray(0, input.maxBytes - size));
            return finish({ ok: true, status, location, contentType, body: Buffer.concat(chunks).toString("utf8"), truncated: true });
          }
          size += chunk.length;
          chunks.push(chunk);
        });
        response.on("end", () => finish({ ok: true, status, location, contentType, body: Buffer.concat(chunks).toString("utf8"), truncated: false }));
        response.on("error", () => finish({ ok: false, transient: true, kind: "connect", detail: "The connection broke while reading the response." }));
      },
    );

    const timer = setTimeout(() => finish({ ok: false, transient: true, kind: "timeout", detail: "The host did not answer in time." }), remaining);

    request.on("error", (error: Error & { code?: string }) => {
      const code = error.code || error.message;
      if (TLS_ERRORS.test(String(code))) {
        return finish({ ok: false, transient: true, kind: "tls", detail: `The HTTPS certificate of ${input.url.hostname} was not accepted (${code}).` });
      }
      finish({ ok: false, transient: true, kind: "connect", detail: `Could not connect to ${input.url.hostname} (${code}).` });
    });
    request.end();
  });
}

/**
 * GET one https URL on a customer's host. `baseHost` is the verified hostname:
 * redirects are followed only to it or to its www form.
 */
export async function fetchHttps(input: { url: string; baseHost: string; maxBytes: number; config?: NetConfig }): Promise<FetchResult> {
  const config = input.config ?? {};
  const deadline = Date.now() + (config.timeoutMs ?? 10_000);
  const hops: Hop[] = [];
  let current = new URL(input.url);

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    if (current.protocol !== "https:") return { ok: false, transient: false, kind: "redirect", redirect: "insecure", detail: "Only https is fetched.", hops };

    const resolved = await resolvePublic(current.hostname, config);
    if (!resolved.ok) {
      return { ok: false, transient: resolved.transient, kind: resolved.kind, detail: resolved.detail, hops };
    }
    if (resolved.addresses.length === 0) {
      return { ok: false, transient: false, kind: "no-address", detail: `${current.hostname} has no address in the DNS.`, hops };
    }
    const address = resolved.addresses.find((candidate) => isIP(candidate) === 4) ?? resolved.addresses[0];

    const response = await requestOnce({ url: current, address, maxBytes: input.maxBytes, deadline, config });
    if (!response.ok) return { ...response, hops };
    hops.push({ url: current.toString(), status: response.status, address });

    if (response.status >= 300 && response.status < 400) {
      if (!response.location) {
        return { ok: false, transient: false, kind: "redirect", redirect: "unreadable", detail: "The host answered with a redirect that has no target.", hops };
      }
      let next: URL;
      try {
        next = new URL(response.location, current);
      } catch {
        return { ok: false, transient: false, kind: "redirect", redirect: "unreadable", detail: "The host answered with a redirect we could not read.", hops };
      }
      if (!redirectAllowed(next, input.baseHost)) {
        return {
          ok: false,
          transient: false,
          kind: "redirect",
          redirect: next.protocol === "https:" ? "other-host" : "insecure",
          detail: `The host redirects to ${next.protocol}//${next.host}, which is not followed.`,
          hops,
        };
      }
      if (hop === MAX_REDIRECTS) {
        return { ok: false, transient: false, kind: "redirect", redirect: "too-many", detail: "The host redirects too many times.", hops };
      }
      current = next;
      continue;
    }

    return {
      ok: true,
      status: response.status,
      body: response.body,
      truncated: response.truncated,
      finalUrl: current.toString(),
      address,
      contentType: response.contentType,
      hops,
    };
  }
  return { ok: false, transient: false, kind: "redirect", redirect: "too-many", detail: "The host redirects too many times.", hops };
}

/** The bare host gave no HTTPS answer at all. Only then is the www form asked instead. */
const NO_ANSWER: ReadonlySet<FetchFailureKind> = new Set<FetchFailureKind>(["no-address", "connect", "tls", "timeout"]);

export type SiteFetch = {
  result: FetchResult;
  /** The URL that produced `result`. */
  url: string;
  /** Set when the bare host gave no answer and the www form was asked instead. */
  fallback: { from: string; kind: FetchFailureKind; detail: string } | null;
};

/**
 * GET one path of a customer's site. The site is the bare host. When the bare host gives
 * no HTTPS answer at all (no address, no connection, no accepted certificate, no answer
 * in time) the www form is asked instead: one proof covers both names. A host that did
 * answer, with any status or redirect, is taken at its word.
 * `tryWww: false` skips the second request, for a host whose www form has no address.
 */
export async function fetchSite(input: { host: string; path: string; maxBytes: number; config?: NetConfig; tryWww?: boolean }): Promise<SiteFetch> {
  const bareUrl = `https://${input.host}${input.path}`;
  const bare = await fetchHttps({ url: bareUrl, baseHost: input.host, maxBytes: input.maxBytes, config: input.config });
  if (bare.ok || !NO_ANSWER.has(bare.kind) || input.tryWww === false) return { result: bare, url: bareUrl, fallback: null };

  const wwwUrl = `https://www.${input.host}${input.path}`;
  const www = await fetchHttps({ url: wwwUrl, baseHost: input.host, maxBytes: input.maxBytes, config: input.config });
  const fallback = { from: bareUrl, kind: bare.kind, detail: bare.detail };
  if (www.ok) return { result: www, url: wwwUrl, fallback };
  // Neither name answered. A private address is the strongest statement. Otherwise the name
  // that exists speaks: www when the bare host has no address, the bare host in every other case.
  if (www.kind === "blocked-address") return { result: www, url: wwwUrl, fallback };
  if (bare.kind === "no-address" && www.kind !== "no-address") return { result: www, url: wwwUrl, fallback };
  return { result: bare, url: bareUrl, fallback: null };
}
