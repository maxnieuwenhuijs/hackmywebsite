// The network side of domain verification, run for real against a local DNS
// server and a local HTTPS site: lookups, the address check, redirects, size and
// time limits. Nothing here needs the app or the database.

import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";
import { register } from "node:module";
import { startFakeDns } from "../support/fake-dns.mjs";
import { startFakeSite } from "../support/fake-site.mjs";

// The app's TypeScript files import each other without an extension. Node needs one.
register(
  `data:text/javascript,${encodeURIComponent(
    `export async function resolve(specifier, context, next) {
       try { return await next(specifier, context); }
       catch (error) {
         if (specifier.startsWith(".") && !/\\.[a-z]+$/i.test(specifier)) return next(specifier + ".ts", context);
         throw error;
       }
     }`,
  )}`,
  import.meta.url,
);
const { fetchHttps, fetchSite, lookupTxt, netConfigFromEnv, resolvePublic, testHooksActive, USER_AGENT } = await import("../../src/lib/verification-net.ts");

const WELL_KNOWN = "/.well-known/hackmywebsite-verification.txt";
let dns;
/** A second DNS server: the name servers of the domains in the tests. The first one is our resolver. */
let own;
let site;
let config;
let caDir;

before(async () => {
  caDir = fs.mkdtempSync(path.join(os.tmpdir(), "hmw-verify-"));
  dns = await startFakeDns();
  own = await startFakeDns();
  site = await startFakeSite({ caFile: path.join(caDir, "ca.pem") });
  config = {
    dnsServers: [dns.server],
    nameServerPort: own.port,
    httpsPort: site.port,
    allowAddresses: ["127.0.0.1"],
    caFile: site.caFile,
    timeoutMs: 4000,
    dnsTimeoutMs: 500,
  };
});

after(async () => {
  await dns.close();
  await own.close();
  await site.close();
  fs.rmSync(caDir, { recursive: true, force: true });
});

let counter = 0;
function host(prefix = "site") {
  counter += 1;
  return `${prefix}-${counter}.unit.test`;
}

/** A host that resolves to the fake site. */
function publish(name, routes = {}) {
  dns.set(name, "A", ["127.0.0.1"]);
  for (const [routePath, route] of Object.entries(routes)) site.set(name, routePath, route);
  return name;
}

const get = (name, routePath = WELL_KNOWN, extra = {}) =>
  fetchHttps({ url: `https://${name}${routePath}`, baseHost: name, maxBytes: 64 * 1024, config: { ...config, ...extra } });

// ----------------------------------------------------------------- DNS

test("a TXT record is read, chunks included, and a missing record is an empty answer", async () => {
  const name = `_hackmywebsite.${host()}`;
  assert.deepEqual(await lookupTxt(name, config), { ok: true, records: [] }, "unknown name");
  dns.set(name, "TXT", ["hmw-verify=abc", "x".repeat(300)]);
  const found = await lookupTxt(name, config);
  assert.equal(found.ok, true);
  assert.deepEqual(found.records.map((chunks) => chunks.join("")), ["hmw-verify=abc", "x".repeat(300)]);
  assert.equal(found.records[1].length, 2, "a long record arrives in two chunks");

  const other = host();
  dns.set(other, "A", ["127.0.0.1"]);
  assert.deepEqual(await lookupTxt(other, config), { ok: true, records: [] }, "name exists, no TXT record");
});

test("a failing DNS server is a failed lookup, never an empty answer", async () => {
  const name = `_hackmywebsite.${host()}`;
  dns.fail(name, "servfail", 5);
  const servfail = await lookupTxt(name, config);
  assert.equal(servfail.ok, false);
  assert.equal(servfail.transient, true);

  const silent = `_hackmywebsite.${host()}`;
  dns.fail(silent, "timeout", 5);
  const timeout = await lookupTxt(silent, config);
  assert.equal(timeout.ok, false);
  assert.equal(timeout.transient, true);
});

/** A registered domain with its own name server. */
function ownDomain() {
  counter += 1;
  const domain = `own-${counter}.test`;
  dns.set(domain, "NS", [`ns.${domain}`]);
  dns.set(`ns.${domain}`, "A", ["127.0.0.1"]);
  return domain;
}

const askedOwn = (name) => own.queries.filter((query) => query.name === name).length;

test("a record our resolver does not know yet is found at the domain's own name servers", async () => {
  const domain = ownDomain();
  for (const name of [`_hackmywebsite.${domain}`, `_hackmywebsite.shop.${domain}`]) {
    assert.deepEqual(await lookupTxt(name, config), { ok: true, records: [] }, "too early: nobody has the record");
    own.set(name, "TXT", ["hmw-verify=new"]);
    assert.deepEqual(await lookupTxt(name, config), { ok: true, records: [["hmw-verify=new"]], nameServers: [`ns.${domain}`] }, name);

    dns.fail(name, "servfail", 5);
    assert.equal((await lookupTxt(name, config)).ok, true, "also when our resolver cannot look it up");
    dns.remove(name);
  }
});

test("an old value at our resolver does not hide the new one, and one record is listed once", async () => {
  const name = `_hackmywebsite.${ownDomain()}`;
  dns.set(name, "TXT", ["hmw-verify=old"]);
  own.set(name, "TXT", ["hmw-verify=new"]);
  assert.deepEqual((await lookupTxt(name, config)).records, [["hmw-verify=new"], ["hmw-verify=old"]]);

  dns.set(name, "TXT", ["hmw-verify=new"]);
  assert.deepEqual((await lookupTxt(name, config)).records, [["hmw-verify=new"]]);
});

test("without an answer from the domain's own name servers our resolver decides", async () => {
  const name = `_hackmywebsite.${ownDomain()}`;
  dns.set(name, "TXT", ["hmw-verify=abc"]);
  for (const mode of [null, "servfail", "refused", "timeout"]) {
    if (mode) own.fail(name, mode, 1);
    assert.deepEqual(await lookupTxt(name, config), { ok: true, records: [["hmw-verify=abc"]] }, String(mode));
  }

  dns.fail(name, "servfail", 5);
  assert.equal((await lookupTxt(name, config)).ok, false, "their 'no such record' does not turn a failed lookup into an answer");
  dns.remove(name);

  const unreachable = ownDomain();
  dns.remove(`ns.${unreachable}`);
  assert.deepEqual(await lookupTxt(`_hackmywebsite.${unreachable}`, config), { ok: true, records: [] }, "a name server without an address");
});

test("a name server is asked only at a public address, and an alias does not lead to somebody else's", async () => {
  const domain = ownDomain();
  const name = `_hackmywebsite.${domain}`;
  own.set(name, "TXT", ["hmw-verify=planted"]);

  assert.deepEqual(await lookupTxt(name, { ...config, allowAddresses: [] }), { ok: true, records: [] }, "its address is not public");
  assert.equal(askedOwn(name), 0);

  dns.set(domain, "CNAME", ["elsewhere.test"]);
  assert.deepEqual(await lookupTxt(name, config), { ok: true, records: [] }, "the domain is an alias");
  assert.equal(askedOwn(name), 0);

  dns.set(domain, "CNAME", []);
  assert.equal((await lookupTxt(name, config)).records.length, 1, "without those two it is asked");
  assert.equal(askedOwn(name), 1);
});

test("addresses are accepted only when every one of them is public", async () => {
  const unknown = host();
  assert.deepEqual(await resolvePublic(unknown, config), { ok: true, addresses: [] });

  const good = host();
  dns.set(good, "A", ["93.184.216.34"]);
  dns.set(good, "AAAA", ["2606:2800:220:1:248:1893:25c8:1946"]);
  const resolved = await resolvePublic(good, config);
  assert.equal(resolved.ok, true);
  assert.deepEqual([...resolved.addresses].sort(), ["2606:2800:220:1:248:1893:25c8:1946", "93.184.216.34"]);

  for (const [type, address] of [
    ["A", "10.0.0.5"],
    ["A", "127.0.0.2"],
    ["A", "169.254.169.254"],
    ["A", "192.168.1.10"],
    ["A", "100.100.100.200"],
    ["AAAA", "::1"],
    ["AAAA", "fd00:ec2::254"],
    ["AAAA", "fe80::1"],
  ]) {
    const name = host("internal");
    dns.set(name, type, [address]);
    const result = await resolvePublic(name, config);
    assert.equal(result.ok, false, address);
    assert.equal(result.kind, "blocked-address", address);
    assert.equal(result.transient, false, address);
  }

  const mixed = host("mixed");
  dns.set(mixed, "A", ["93.184.216.34", "10.0.0.5"]);
  assert.equal((await resolvePublic(mixed, config)).ok, false, "one private address among public ones is enough to refuse");

  const loopback = host();
  dns.set(loopback, "A", ["127.0.0.1"]);
  assert.equal((await resolvePublic(loopback, config)).ok, true, "the one allowed test address");
  assert.equal((await resolvePublic(loopback, { ...config, allowAddresses: [] })).ok, false, "without the test allowance loopback is refused");
});

test("when one address family cannot be looked up the answer is unknown, not empty", async () => {
  const name = host();
  dns.set(name, "A", ["93.184.216.34"]);
  dns.fail(name, "servfail", 4);
  const result = await resolvePublic(name, config);
  assert.equal(result.ok, false);
  assert.equal(result.kind, "lookup-failed");
  assert.equal(result.transient, true);
});

// --------------------------------------------------------------- HTTPS

test("the file is fetched over validated HTTPS from the checked address", async () => {
  const name = publish(host(), { [WELL_KNOWN]: { body: "hmw-verify=abc\n" } });
  const result = await get(name);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.status, 200);
  assert.equal(result.body, "hmw-verify=abc\n");
  assert.equal(result.truncated, false);
  assert.equal(result.address, "127.0.0.1");
  assert.equal(result.finalUrl, `https://${name}${WELL_KNOWN}`);
  assert.deepEqual(result.hops, [{ url: `https://${name}${WELL_KNOWN}`, status: 200, address: "127.0.0.1" }]);
  const seen = site.requests.filter((request) => request.host === name);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].userAgent, USER_AGENT, "we identify ourselves");
});

test("a 404 comes back as a response, not as an error", async () => {
  const name = publish(host());
  const result = await get(name);
  assert.equal(result.ok, true);
  assert.equal(result.status, 404);
});

test("a redirect to the www form of the same host is followed", async () => {
  const name = host();
  publish(name, { [WELL_KNOWN]: { status: 301, location: `https://www.${name}${WELL_KNOWN}` } });
  publish(`www.${name}`, { [WELL_KNOWN]: { body: "hmw-verify=www" } });
  const result = await get(name);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.body, "hmw-verify=www");
  assert.equal(result.finalUrl, `https://www.${name}${WELL_KNOWN}`);
  assert.deepEqual(result.hops.map((hop) => hop.status), [301, 200]);
});

test("a relative redirect on the same host is followed", async () => {
  const name = publish(host(), { [WELL_KNOWN]: { status: 302, location: "/moved.txt" }, "/moved.txt": { body: "hmw-verify=moved" } });
  const result = await get(name);
  assert.equal(result.ok, true);
  assert.equal(result.body, "hmw-verify=moved");
});

test("a redirect anywhere else is refused and never requested", async () => {
  const victim = publish(host("victim"), { "/secret": { body: "internal data" } });
  const cases = {
    "another host": `https://${victim}/secret`,
    "a subdomain": "https://api.SELF/secret",
    "plain http": "http://SELF/secret",
    "another port": "https://SELF:8443/secret",
    "loopback by address": "https://127.0.0.1/secret",
    "cloud metadata": "http://169.254.169.254/latest/meta-data/",
    "userinfo trick": "https://SELF@evil.example/secret",
  };
  for (const [label, target] of Object.entries(cases)) {
    const name = host("redirector");
    publish(name, { [WELL_KNOWN]: { status: 302, location: target.replace("SELF", name) } });
    const before = site.requests.length;
    const result = await get(name);
    assert.equal(result.ok, false, label);
    assert.equal(result.kind, "redirect", label);
    assert.equal(result.transient, false, label);
    assert.equal(site.requests.length, before + 1, `${label}: only the first request was made`);
  }
});

test("more than three redirects are refused", async () => {
  const name = host();
  publish(name, {
    [WELL_KNOWN]: { status: 302, location: "/1" },
    "/1": { status: 302, location: "/2" },
    "/2": { status: 302, location: "/3" },
    "/3": { status: 302, location: "/4" },
    "/4": { body: "too far" },
  });
  const result = await get(name);
  assert.equal(result.ok, false);
  assert.equal(result.kind, "redirect");
  assert.match(result.detail, /too many/);
});

test("a redirect to a www host that resolves to a private address is refused", async () => {
  const name = host();
  publish(name, { [WELL_KNOWN]: { status: 302, location: `https://www.${name}${WELL_KNOWN}` } });
  dns.set(`www.${name}`, "A", ["10.0.0.5"]);
  const result = await get(name);
  assert.equal(result.ok, false);
  assert.equal(result.kind, "blocked-address");
});

test("a host that resolves to a private or loopback address is refused before any connection", async () => {
  for (const address of ["10.0.0.5", "127.0.0.2", "169.254.169.254", "192.168.0.1"]) {
    const name = host("private");
    dns.set(name, "A", [address]);
    site.set(name, WELL_KNOWN, { body: "hmw-verify=abc" });
    const started = Date.now();
    const result = await get(name);
    assert.equal(result.ok, false, address);
    assert.equal(result.kind, "blocked-address", address);
    assert.equal(result.transient, false, address);
    assert.ok(Date.now() - started < 1500, `${address}: refused at once, no connection attempt`);
    assert.equal(site.requests.filter((request) => request.host === name).length, 0, address);
  }
});

test("a host without an address is a definite answer", async () => {
  const result = await get(host("nowhere"));
  assert.equal(result.ok, false);
  assert.equal(result.kind, "no-address");
  assert.equal(result.transient, false);
});

test("a large body is cut off at the limit", async () => {
  const name = publish(host(), { [WELL_KNOWN]: { sizeBytes: 50 * 1024 * 1024 } });
  const started = Date.now();
  const result = await get(name);
  assert.equal(result.ok, true);
  assert.equal(result.truncated, true);
  assert.equal(result.body.length, 64 * 1024);
  assert.ok(Date.now() - started < 3000, "we stop reading instead of downloading 50 MB");
});

test("a host that never answers or drips its answer hits the time limit", async () => {
  const silent = publish(host(), { [WELL_KNOWN]: { hang: true } });
  let started = Date.now();
  let result = await get(silent, WELL_KNOWN, { timeoutMs: 1200 });
  assert.equal(result.ok, false);
  assert.equal(result.kind, "timeout");
  assert.equal(result.transient, true);
  assert.ok(Date.now() - started < 3000);

  const slow = publish(host(), { [WELL_KNOWN]: { drip: true } });
  started = Date.now();
  result = await get(slow, WELL_KNOWN, { timeoutMs: 1500 });
  assert.equal(result.ok, false);
  assert.equal(result.kind, "timeout");
  assert.ok(Date.now() - started < 3500);
});

test("a certificate for another name or from an unknown authority is not accepted", async () => {
  const mismatch = publish(host("mismatch"), { [WELL_KNOWN]: { body: "hmw-verify=abc" } });
  site.setTls(mismatch, "mismatch");
  let result = await get(mismatch);
  assert.equal(result.ok, false, JSON.stringify(result));
  assert.equal(result.kind, "tls");

  const untrusted = publish(host("untrusted"), { [WELL_KNOWN]: { body: "hmw-verify=abc" } });
  site.setTls(untrusted, "untrusted");
  result = await get(untrusted);
  assert.equal(result.ok, false);
  assert.equal(result.kind, "tls");

  const noAuthority = publish(host(), { [WELL_KNOWN]: { body: "hmw-verify=abc" } });
  result = await get(noAuthority, WELL_KNOWN, { caFile: undefined });
  assert.equal(result.ok, false, "without the test authority the fake site is not trusted either");
  assert.equal(result.kind, "tls");
});

test("a closed port is a connection failure that may be retried", async () => {
  const name = publish(host(), { [WELL_KNOWN]: { body: "x" } });
  const result = await get(name, WELL_KNOWN, { httpsPort: 9 });
  assert.equal(result.ok, false);
  assert.ok(["connect", "timeout"].includes(result.kind), result.kind);
  assert.equal(result.transient, true);
});

// ------------------------------------------------- the site and its www form

const siteFetch = (name, extra = {}, tryWww = true) => fetchSite({ host: name, path: WELL_KNOWN, maxBytes: 64 * 1024, config: { ...config, ...extra }, tryWww });
const requestsTo = (name) => site.requests.filter((request) => request.host === name).length;

test("when the domain gives no HTTPS answer at all, the www form is asked instead", async () => {
  const name = publish(host("fallback"), { [WELL_KNOWN]: { body: "bare" } });
  site.setTls(name, "untrusted");
  publish(`www.${name}`, { [WELL_KNOWN]: { body: "hmw-verify=www" } });
  const fetched = await siteFetch(name);
  assert.equal(fetched.result.ok, true, JSON.stringify(fetched));
  assert.equal(fetched.result.body, "hmw-verify=www");
  assert.equal(fetched.url, `https://www.${name}${WELL_KNOWN}`);
  assert.equal(fetched.fallback.from, `https://${name}${WELL_KNOWN}`);
  assert.equal(fetched.fallback.kind, "tls");

  // A domain without any address goes to www the same way.
  const nowhere = host("fallback");
  publish(`www.${nowhere}`, { [WELL_KNOWN]: { body: "hmw-verify=www2" } });
  const viaWww = await siteFetch(nowhere);
  assert.equal(viaWww.result.ok, true);
  assert.equal(viaWww.fallback.kind, "no-address");
});

test("a domain that answers, with any status or redirect, is taken at its word", async () => {
  const notFound = publish(host("word"));
  publish(`www.${notFound}`, { [WELL_KNOWN]: { body: "hmw-verify=www" } });
  const fetched = await siteFetch(notFound);
  assert.equal(fetched.result.ok, true);
  assert.equal(fetched.result.status, 404, "the bare name's 404 is the answer");
  assert.equal(fetched.fallback, null);
  assert.equal(requestsTo(`www.${notFound}`), 0, "the www form was not asked");

  const redirector = host("word");
  publish(redirector, { [WELL_KNOWN]: { status: 302, location: `http://${redirector}${WELL_KNOWN}` } });
  publish(`www.${redirector}`, { [WELL_KNOWN]: { body: "hmw-verify=www" } });
  const refused = await siteFetch(redirector);
  assert.equal(refused.result.ok, false);
  assert.equal(refused.result.kind, "redirect");
  assert.equal(refused.result.redirect, "insecure");
  assert.equal(requestsTo(`www.${redirector}`), 0);
});

test("when neither name answers, the name that exists speaks, and tryWww: false asks only once", async () => {
  // Both names refuse: the bare host's failure is reported, without a fallback note.
  const both = publish(host("neither"));
  site.setTls(both, "untrusted");
  publish(`www.${both}`);
  site.setTls(`www.${both}`, "mismatch");
  const failed = await siteFetch(both);
  assert.equal(failed.result.ok, false);
  assert.equal(failed.result.kind, "tls");
  assert.equal(failed.url, `https://${both}${WELL_KNOWN}`);
  assert.equal(failed.fallback, null);

  // The bare host has no address and www does not answer: www's failure is the one that says something.
  const onlyWww = host("neither");
  publish(`www.${onlyWww}`);
  site.setTls(`www.${onlyWww}`, "untrusted");
  const wwwFailed = await siteFetch(onlyWww);
  assert.equal(wwwFailed.result.kind, "tls");
  assert.equal(wwwFailed.url, `https://www.${onlyWww}${WELL_KNOWN}`);

  // A www form on a private address is reported as such: it is the strongest statement.
  const blocked = publish(host("neither"));
  site.setTls(blocked, "untrusted");
  dns.set(`www.${blocked}`, "A", ["10.0.0.5"]);
  assert.equal((await siteFetch(blocked)).result.kind, "blocked-address");

  // tryWww: false (the www form has no address) asks the bare host only.
  const single = publish(host("neither"));
  site.setTls(single, "untrusted");
  publish(`www.${single}`, { [WELL_KNOWN]: { body: "hmw-verify=www" } });
  const once = await siteFetch(single, {}, false);
  assert.equal(once.result.ok, false);
  assert.equal(once.fallback, null);
  assert.equal(requestsTo(`www.${single}`), 0);
});

// ------------------------------------------------------------ test hooks

test("the test overrides are honoured only on a local deployment that runs as the test stack", () => {
  const hooks = { VERIFY_DNS_SERVER: "127.0.0.1:18053", VERIFY_HTTPS_PORT: "18443", VERIFY_ALLOW_ADDRESSES: "127.0.0.1", VERIFY_CA_FILE: "/tmp/ca.pem" };
  const active = netConfigFromEnv({ NODE_ENV: "development", HMW_TEST_STACK: "1", ...hooks });
  assert.deepEqual(active, { dnsServers: ["127.0.0.1:18053"], httpsPort: 18443, allowAddresses: ["127.0.0.1"], caFile: "/tmp/ca.pem" });
  assert.equal(testHooksActive(active), true);

  assert.deepEqual(netConfigFromEnv({ NODE_ENV: "development", ...hooks }), {}, "no HMW_TEST_STACK");
  assert.deepEqual(netConfigFromEnv({ NODE_ENV: "development", HMW_TEST_STACK: "0", ...hooks }), {});
  assert.deepEqual(netConfigFromEnv({ NODE_ENV: "production", AUTH_URL: "https://hackmywebsite.ai", HMW_TEST_STACK: "1", ...hooks }), {}, "a real host ignores every override");
  assert.deepEqual(
    netConfigFromEnv({ NODE_ENV: "production", AUTH_URL: "http://localhost:3123", HMW_TEST_STACK: "1", ...hooks }),
    active,
    "a production build on a local address is still local",
  );
  assert.equal(testHooksActive({}), false);
});

test("even when honoured, the overrides can only point at loopback", () => {
  const base = { NODE_ENV: "development", HMW_TEST_STACK: "1" };
  assert.deepEqual(netConfigFromEnv({ ...base, VERIFY_DNS_SERVER: "8.8.8.8:53" }), {});
  assert.deepEqual(netConfigFromEnv({ ...base, VERIFY_DNS_SERVER: "evil.example:53" }), {});
  assert.deepEqual(netConfigFromEnv({ ...base, VERIFY_ALLOW_ADDRESSES: "10.0.0.5, 169.254.169.254,127.0.0.1" }), { allowAddresses: ["127.0.0.1"] });
  assert.deepEqual(netConfigFromEnv({ ...base, VERIFY_HTTPS_PORT: "0" }), {});
  assert.deepEqual(netConfigFromEnv({ ...base, VERIFY_HTTPS_PORT: "abc" }), {});
});
