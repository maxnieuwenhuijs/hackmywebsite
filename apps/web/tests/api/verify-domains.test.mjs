// Adding a domain (D5), the stable publish value (D2), and the DNS, file and meta
// checks run for real against the fake DNS server and the fake HTTPS site.

import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { disconnect, prisma } from "../support/db.mjs";
import { TEST } from "../support/env.mjs";
import { uniqueEmail, uniqueHost } from "../support/factories.mjs";
import { Client, waitForApp } from "../support/http.mjs";
import {
  PUBLISH_VALUE,
  TXT_LABEL,
  WELL_KNOWN,
  addDomain,
  checkNow,
  dns,
  domainPage,
  networkReady,
  pageText,
  pointAtSite,
  publishFile,
  publishMeta,
  publishTxt,
  publishValueFor,
  readPublishValue,
  removeTxt,
  signedInCustomer,
  site,
} from "../support/verify.mjs";

const DAY = 24 * 60 * 60 * 1000;

// Known before the suites are declared, because a suite decides at declaration whether it is skipped.
await waitForApp();
const network = await networkReady();

before(async () => {
  await waitForApp();
});

after(async () => {
  await disconnect();
});

const domainRow = (id) => prisma.domain.findUniqueOrThrow({ where: { id } });
const proofsOf = (domainId) => prisma.ownershipProof.findMany({ where: { domainId }, orderBy: { verifiedAt: "asc" } });
const needsNetwork = () => (network.ready ? false : `skipped: ${network.reason}`);

async function customerWithDomain(prefix = "dom") {
  const customer = await signedInCustomer(uniqueEmail(prefix));
  const host = uniqueHost(prefix);
  const added = await addDomain(customer.client, host);
  assert.equal(added.notice, "added", JSON.stringify(added));
  const value = await readPublishValue(customer.client, added.domain);
  return { ...customer, host, domainId: added.domain, value };
}

// --------------------------------------------------------------- adding

describe("adding a domain", () => {
  test("a hostname or URL is stored as the bare host, and adding it twice finds the same row", async () => {
    const { client, user } = await signedInCustomer(uniqueEmail("add"));
    const host = uniqueHost("add");
    const first = await addDomain(client, `  https://WWW.${host.toUpperCase()}/shop?x=1  `);
    assert.equal(first.status, 303);
    assert.equal(first.notice, "added");
    assert.equal(first.row.hostname, host);
    assert.equal(first.row.status, "PENDING");
    assert.equal(first.row.userId, user.id);

    const second = await addDomain(client, host);
    assert.equal(second.notice, "exists");
    assert.equal(second.domain, first.domain);
    assert.equal(await prisma.domain.count({ where: { userId: user.id } }), 1);

    const audit = await prisma.auditLog.findFirst({ where: { target: `domain:${first.domain}`, action: "domain.add" } });
    assert.ok(audit, "adding a domain is audited");
    assert.equal(audit.ip, client.ip);
  });

  test("hosts that can never be a target are refused with a reason (D5)", async () => {
    const { client, user } = await signedInCustomer(uniqueEmail("add"));
    const refused = {
      "127.0.0.1": "ip",
      "http://10.0.0.5/": "ip",
      "2130706433": "ip",
      "[::1]": "ip",
      localhost: "single-label",
      intranet: "single-label",
      "db.internal": "local",
      "printer.local": "local",
      "app.localhost": "local",
      "co.uk": "suffix",
      "github.io": "suffix",
      "agency.gov": "government",
      "base.mil": "government",
      "council.gov.uk": "government",
      "example.com:8443": "port",
      "not a domain": "invalid",
      "exa_mple.com": "invalid",
    };
    for (const [input, error] of Object.entries(refused)) {
      const result = await addDomain(client, input);
      assert.equal(result.status, 303, input);
      assert.equal(result.error, error, input);
      assert.equal(result.domain, undefined, input);
    }
    assert.equal(await prisma.domain.count({ where: { userId: user.id } }), 0, "nothing was stored");
    const page = await (await client.get("/domains?error=government")).text();
    assert.match(page, /Government and military domains are not accepted/);
  });

  test("a host that already points at a private address is refused (D5)", { skip: needsNetwork() }, async () => {
    const { client, user } = await signedInCustomer(uniqueEmail("add"));
    for (const address of ["10.0.0.5", "169.254.169.254", "192.168.1.20", "127.0.0.2"]) {
      const host = uniqueHost("private");
      await dns.set(host, "A", [address]);
      const result = await addDomain(client, host);
      assert.equal(result.error, "private", address);
    }
    const viaWww = uniqueHost("private");
    await dns.set(`www.${viaWww}`, "A", ["10.1.2.3"]);
    assert.equal((await addDomain(client, viaWww)).error, "private", "the www form counts too");
    assert.equal(await prisma.domain.count({ where: { userId: user.id } }), 0);
  });
});

// -------------------------------------------------------- publish value

describe("the value to publish (D2)", () => {
  test("it is the same on every tab, on every visit and in a new session, and never in a URL", async () => {
    const customer = await customerWithDomain("value");
    assert.match(customer.value, /^hmw-verify=[0-9a-f]{40}$/);
    assert.equal(customer.value, publishValueFor(await domainRow(customer.domainId)));

    for (const method of ["dns", "file", "meta"]) {
      assert.equal(await readPublishValue(customer.client, customer.domainId, method), customer.value, method);
    }
    // A customer who comes back later, in another browser.
    const later = new Client();
    await later.loginAs(customer.email);
    assert.equal(await readPublishValue(later, customer.domainId), customer.value);

    const page = await domainPage(later, customer.domainId, "dns");
    assert.ok(page.html.includes(`${TXT_LABEL}.${customer.host}`), "the record name is shown");
    const file = await domainPage(later, customer.domainId, "file");
    assert.ok(file.html.includes(`https://${customer.host}${WELL_KNOWN}`), "the file address is shown");
    const meta = await domainPage(later, customer.domainId, "meta");
    assert.ok(meta.html.includes(`&lt;meta name=&quot;hackmywebsite-verification&quot; content=&quot;${customer.value}&quot;&gt;`), "the meta tag is shown as text");

    // Nothing is created by looking: the old page minted a new token on every "Set up" click.
    assert.equal(await prisma.domainVerification.count({ where: { domainId: customer.domainId } }), 0);
  });

  test("two accounts get different values for the same host", async () => {
    const host = uniqueHost("two");
    const a = await signedInCustomer(uniqueEmail("two"));
    const b = await signedInCustomer(uniqueEmail("two"));
    const domainA = await addDomain(a.client, host);
    const domainB = await addDomain(b.client, host);
    assert.equal(domainB.notice, "added");
    assert.notEqual(domainA.domain, domainB.domain);
    const valueA = await readPublishValue(a.client, domainA.domain);
    const valueB = await readPublishValue(b.client, domainB.domain);
    assert.notEqual(valueA, valueB);
  });
});

// ------------------------------------------------------------------ DNS

describe("DNS TXT record", { skip: needsNetwork() }, () => {
  test("the published record verifies the domain and is kept as evidence (D7)", async () => {
    const customer = await customerWithDomain("dns");
    const before = Date.now();
    await publishTxt(customer.host, ["v=spf1 -all", customer.value]);

    const result = await checkNow(customer.client, customer.domainId, "dns");
    assert.equal(result.status, 303);
    assert.equal(result.notice, "verified", JSON.stringify(result));

    const domain = await domainRow(customer.domainId);
    assert.equal(domain.status, "VERIFIED");
    assert.equal(domain.verifiedMethod, "dns");
    const days = (domain.expiresAt.getTime() - before) / DAY;
    assert.ok(days > 89.9 && days < 90.1);

    const [proof, ...rest] = await proofsOf(domain.id);
    assert.equal(rest.length, 0);
    assert.equal(proof.method, "dns");
    assert.equal(proof.accountEmail, customer.email);
    assert.equal(proof.ip, customer.client.ip);
    assert.equal(proof.evidence.recordName, `${TXT_LABEL}.${customer.host}`);
    assert.equal(proof.evidence.expected, customer.value);
    assert.deepEqual(proof.evidence.records, ["v=spf1 -all", customer.value], "the exact TXT values that were seen");
    assert.deepEqual(proof.evidence.addresses, { host: [], www: [] });
    assert.deepEqual(proof.scope.hosts, [customer.host, `www.${customer.host}`]);
    assert.match(proof.evidenceHash, /^[0-9a-f]{64}$/);

    const asked = await dns.queries(`${TXT_LABEL}.${customer.host}`);
    assert.ok(asked.some((query) => query.type === "TXT"), "the app really asked the DNS");
  });

  test("no record, a wrong value and a value inside a longer string do not verify", async () => {
    const customer = await customerWithDomain("dns");
    assert.equal((await checkNow(customer.client, customer.domainId, "dns")).error, "dns-missing");

    await publishTxt(customer.host, ["hmw-verify=0000000000000000000000000000000000000000"]);
    assert.equal((await checkNow(customer.client, customer.domainId, "dns")).error, "dns-mismatch");

    await publishTxt(customer.host, [`prefix ${customer.value} suffix`]);
    assert.equal((await checkNow(customer.client, customer.domainId, "dns")).error, "dns-mismatch", "a substring is not enough");

    assert.equal((await domainRow(customer.domainId)).status, "PENDING");
    assert.equal((await proofsOf(customer.domainId)).length, 0);
    const attempt = await prisma.domainVerification.findFirstOrThrow({ where: { domainId: customer.domainId, method: "dns" } });
    assert.equal(attempt.attempts, 3, "tries are counted");
    assert.match(attempt.lastError, /^dns-mismatch/);
    assert.equal(attempt.ip, customer.client.ip);

    const page = await domainPage(customer.client, customer.domainId, "dns");
    assert.match(page.html, /Checked 3 times/);
  });

  test("another account's record does not verify my domain, and both records can live side by side", async () => {
    const host = uniqueHost("pair");
    const a = await signedInCustomer(uniqueEmail("pair"));
    const b = await signedInCustomer(uniqueEmail("pair"));
    const domainA = await addDomain(a.client, host);
    const domainB = await addDomain(b.client, host);
    const valueA = await readPublishValue(a.client, domainA.domain);
    const valueB = await readPublishValue(b.client, domainB.domain);

    await publishTxt(host, [valueA]);
    assert.equal((await checkNow(b.client, domainB.domain, "dns")).error, "dns-mismatch", "B cannot ride on A's record");
    assert.equal((await checkNow(a.client, domainA.domain, "dns")).notice, "verified");
    assert.equal((await domainRow(domainB.domain)).status, "PENDING");

    await publishTxt(host, [valueA, valueB]);
    assert.equal((await checkNow(b.client, domainB.domain, "dns")).notice, "verified");
  });

  test("a DNS failure decides nothing", async () => {
    const customer = await customerWithDomain("dns");
    await publishTxt(customer.host, [customer.value]);
    await dns.fail(`${TXT_LABEL}.${customer.host}`, "servfail", 4);
    const result = await checkNow(customer.client, customer.domainId, "dns");
    assert.equal(result.error, "lookup");
    assert.equal((await domainRow(customer.domainId)).status, "PENDING");
    // The record is there, so the next try succeeds.
    await dns.remove(`${TXT_LABEL}.${customer.host}`);
    await publishTxt(customer.host, [customer.value]);
    assert.equal((await checkNow(customer.client, customer.domainId, "dns")).notice, "verified");
  });

  test("a host that resolves to a private address is not verified, even with the right record (D5)", async () => {
    const customer = await customerWithDomain("dns");
    await publishTxt(customer.host, [customer.value]);
    await dns.set(customer.host, "A", ["10.0.0.5"]);
    assert.equal((await checkNow(customer.client, customer.domainId, "dns")).error, "private");
    await dns.set(customer.host, "A", ["93.184.216.34"]);
    await dns.set(`www.${customer.host}`, "AAAA", ["fd00:ec2::254"]);
    assert.equal((await checkNow(customer.client, customer.domainId, "dns")).error, "private", "the www form is checked too");
    assert.equal((await domainRow(customer.domainId)).status, "PENDING");

    await dns.set(`www.${customer.host}`, "AAAA", ["2606:2800:220:1:248:1893:25c8:1946"]);
    assert.equal((await checkNow(customer.client, customer.domainId, "dns")).notice, "verified");
    const [proof] = await proofsOf(customer.domainId);
    assert.deepEqual(proof.evidence.addresses, { host: ["93.184.216.34"], www: ["2606:2800:220:1:248:1893:25c8:1946"] }, "where the name pointed is part of the record");
  });

  test("checking again while verified writes a new proof and a fresh 90 days", async () => {
    const customer = await customerWithDomain("dns");
    await publishTxt(customer.host, [customer.value]);
    assert.equal((await checkNow(customer.client, customer.domainId, "dns")).notice, "verified");
    // Pretend the first proof is 80 days old.
    const aged = new Date(Date.now() + 10 * DAY);
    await prisma.domain.update({ where: { id: customer.domainId }, data: { expiresAt: aged } });
    assert.equal((await checkNow(customer.client, customer.domainId, "dns")).notice, "verified");
    const domain = await domainRow(customer.domainId);
    assert.ok(domain.expiresAt.getTime() > Date.now() + 89 * DAY, "a fresh 90 days");
    const proofs = await proofsOf(customer.domainId);
    assert.equal(proofs.length, 2, "every success is its own immutable proof");
    assert.equal(domain.evidence.proofId, proofs[1].id);
  });
});

// ----------------------------------------------------------------- file

describe("file on the site", { skip: needsNetwork() }, () => {
  test("the file verifies the domain and the fetched content is kept as evidence", async () => {
    const customer = await customerWithDomain("file");
    await publishFile(customer.host, customer.value);
    const result = await checkNow(customer.client, customer.domainId, "file");
    assert.equal(result.notice, "verified", JSON.stringify(result));

    const [proof] = await proofsOf(customer.domainId);
    assert.equal(proof.method, "file");
    assert.equal(proof.evidence.url, `https://${customer.host}${WELL_KNOWN}`);
    assert.equal(proof.evidence.finalUrl, `https://${customer.host}${WELL_KNOWN}`);
    assert.equal(proof.evidence.status, 200);
    assert.equal(proof.evidence.content, `${customer.value}\n`, "the content that was served");
    assert.equal(proof.evidence.connectedTo, "127.0.0.1", "the address we connected to");
    assert.match(proof.evidence.contentSha256, /^[0-9a-f]{64}$/);

    const requests = await site.requests(customer.host);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].path, WELL_KNOWN);
    assert.match(requests[0].userAgent, /^hackmywebsite-verification\//, "we say who we are");
  });

  test("a redirect to the www form is followed", async () => {
    const customer = await customerWithDomain("file");
    await pointAtSite(customer.host);
    await site.set(customer.host, WELL_KNOWN, { status: 301, location: `https://www.${customer.host}${WELL_KNOWN}` });
    await publishFile(`www.${customer.host}`, customer.value);
    assert.equal((await checkNow(customer.client, customer.domainId, "file")).notice, "verified");
    const [proof] = await proofsOf(customer.domainId);
    assert.equal(proof.evidence.finalUrl, `https://www.${customer.host}${WELL_KNOWN}`);
    assert.deepEqual(proof.evidence.hops.map((hop) => hop.status), [301, 200]);
  });

  test("when only the www form has an address, the file is fetched there", async () => {
    const customer = await customerWithDomain("file");
    await publishFile(`www.${customer.host}`, customer.value);
    assert.equal((await checkNow(customer.client, customer.domainId, "file")).notice, "verified");
    const [proof] = await proofsOf(customer.domainId);
    assert.equal(proof.evidence.url, `https://www.${customer.host}${WELL_KNOWN}`);
  });

  test("when the domain gives no answer over HTTPS, the file is fetched from its www form", async () => {
    const customer = await customerWithDomain("fallback");
    // The bare name has an address but no certificate we accept: no HTTPS answer at all.
    await pointAtSite(customer.host);
    await site.tls(customer.host, "untrusted");
    await publishFile(`www.${customer.host}`, customer.value);
    const result = await checkNow(customer.client, customer.domainId, "file");
    assert.equal(result.notice, "verified", JSON.stringify(result));

    const [proof] = await proofsOf(customer.domainId);
    assert.equal(proof.evidence.url, `https://www.${customer.host}${WELL_KNOWN}`);
    assert.equal(proof.evidence.finalUrl, `https://www.${customer.host}${WELL_KNOWN}`);
    assert.equal(proof.evidence.fallback.from, `https://${customer.host}${WELL_KNOWN}`, "the record says the bare name was asked first");
    assert.equal(proof.evidence.fallback.kind, "tls");
    assert.equal((await site.requests(`www.${customer.host}`)).length, 1);
  });

  test("a domain that does answer is taken at its word, even when its www form has the file", async () => {
    const customer = await customerWithDomain("fallback");
    await pointAtSite(customer.host);
    await publishFile(`www.${customer.host}`, customer.value);
    assert.equal((await checkNow(customer.client, customer.domainId, "file")).error, "file-missing", "the bare name answered 404");
    assert.deepEqual(await site.requests(`www.${customer.host}`), [], "the www form was not asked");
    assert.equal((await domainRow(customer.domainId)).status, "PENDING");
  });

  test("the last result says what we received: blocked, not found, other content or a redirect we do not follow", async () => {
    const customer = await customerWithDomain("last");
    await pointAtSite(customer.host);
    const fileAddress = `https://${customer.host}${WELL_KNOWN}`;
    const lastResult = async () => {
      const html = (await domainPage(customer.client, customer.domainId, "file")).html;
      const block = html.match(/<div data-last-result="([^"]+)"[^>]*>([\s\S]*?)<\/div>/);
      assert.ok(block, "the file tab shows the last result");
      return { key: block[1], text: pageText(block[2]).trim() };
    };
    const check = async (route, error) => {
      await site.set(customer.host, WELL_KNOWN, route);
      assert.equal((await checkNow(customer.client, customer.domainId, "file")).error, error);
      return lastResult();
    };

    let last = await check({ status: 403, body: "Request blocked by the firewall" }, "file-blocked");
    assert.equal(last.key, "file-blocked");
    assert.equal(
      last.text,
      `Checked 1 time. Last result: The site refused our request for the file. A firewall or bot protection is probably turning us away. Let our request through, or use the DNS record. What we received: ${fileAddress} answered with status 403.`,
    );

    last = await check({ status: 404, body: "Not here" }, "file-missing");
    assert.match(last.text, /^Checked 2 times\. Last result: The site answered that there is no file at that address\./);
    assert.ok(last.text.endsWith(`What we received: ${fileAddress} answered with status 404.`), last.text);

    last = await check({ body: `hmw-verify=${"0".repeat(40)}\n` }, "file-mismatch");
    assert.match(last.text, /Last result: We found the file, but your value is not in it on a line of its own\./);
    assert.ok(last.text.endsWith(`What we received: The file at ${fileAddress} does not contain the expected value on a line of its own.`), last.text);

    last = await check({ status: 301, location: `http://${customer.host}${WELL_KNOWN}` }, "redirect-insecure");
    assert.match(last.text, /Last result: The site redirects to an address without HTTPS\./);
    assert.ok(last.text.endsWith(`What we received: The host redirects to http://${customer.host}, which is not followed.`), last.text);

    last = await check({ status: 302, location: `https://elsewhere.${customer.host}/hackmywebsite.txt` }, "redirect");
    assert.match(last.text, /Last result: The site redirects to an address we do not follow\. We only follow redirects to the same host or its www form, over HTTPS on the standard port\./);
    assert.ok(last.text.endsWith(`What we received: The host redirects to https://elsewhere.${customer.host}, which is not followed.`), last.text);
    assert.equal((await domainRow(customer.domainId)).status, "PENDING");

    // Once the file is right, the domain is verified and the line is gone.
    await site.set(customer.host, WELL_KNOWN, { body: `${customer.value}\n` });
    assert.equal((await checkNow(customer.client, customer.domainId, "file")).notice, "verified");
    assert.ok(!(await domainPage(customer.client, customer.domainId, "file")).html.includes("data-last-result"));
  });

  test("a missing file, wrong content and a page that only mentions the value do not verify", async () => {
    const customer = await customerWithDomain("file");
    await pointAtSite(customer.host);
    assert.equal((await checkNow(customer.client, customer.domainId, "file")).error, "file-missing", "404");

    await site.set(customer.host, WELL_KNOWN, { body: "hmw-verify=0000000000000000000000000000000000000000" });
    assert.equal((await checkNow(customer.client, customer.domainId, "file")).error, "file-mismatch");

    await site.set(customer.host, WELL_KNOWN, { body: `<html><body>Your token is ${customer.value}</body></html>` });
    assert.equal((await checkNow(customer.client, customer.domainId, "file")).error, "file-mismatch", "the value must be a line of its own");

    await site.set(customer.host, WELL_KNOWN, { status: 404, body: customer.value });
    assert.equal((await checkNow(customer.client, customer.domainId, "file")).error, "file-missing", "a 404 page that carries the value does not count");

    await site.set(customer.host, WELL_KNOWN, { status: 503, body: customer.value });
    assert.equal((await checkNow(customer.client, customer.domainId, "file")).error, "server", "a server error decides nothing");

    assert.equal((await domainRow(customer.domainId)).status, "PENDING");
  });

  test("the fetch cannot be steered anywhere else (SSRF)", async () => {
    const victim = uniqueHost("victim");
    await pointAtSite(victim);
    await site.set(victim, "/internal", { body: "internal data" });

    const targets = {
      "another host": `https://${victim}/internal`,
      "plain http": "http://SELF/internal",
      "another port": "https://SELF:8443/internal",
      "an address": "https://127.0.0.1/internal",
      "the metadata service": "http://169.254.169.254/latest/meta-data/",
    };
    for (const [label, target] of Object.entries(targets)) {
      const customer = await customerWithDomain("ssrf");
      await pointAtSite(customer.host);
      await site.set(customer.host, WELL_KNOWN, { status: 302, location: target.replace("SELF", customer.host) });
      const result = await checkNow(customer.client, customer.domainId, "file");
      // A redirect to plain http has its own message ("redirect-insecure"); every other target is "redirect".
      assert.equal(result.error, target.startsWith("http://") ? "redirect-insecure" : "redirect", label);
      assert.equal((await site.requests(customer.host)).length, 1, `${label}: one request, to the customer's host`);
    }
    assert.deepEqual(await site.requests(victim), [], "the other host was never contacted");

    // A host that resolves to an internal address is refused before any connection.
    const rebound = await customerWithDomain("ssrf");
    await dns.set(rebound.host, "A", ["127.0.0.2"]);
    await site.set(rebound.host, WELL_KNOWN, { body: rebound.value });
    assert.equal((await checkNow(rebound.client, rebound.domainId, "file")).error, "private");
    assert.deepEqual(await site.requests(rebound.host), []);
  });

  test("a huge or endless answer is cut off and the app stays healthy", async () => {
    const big = await customerWithDomain("big");
    await pointAtSite(big.host);
    await site.set(big.host, WELL_KNOWN, { sizeBytes: 60 * 1024 * 1024 });
    let started = Date.now();
    assert.equal((await checkNow(big.client, big.domainId, "file")).error, "file-mismatch");
    assert.ok(Date.now() - started < 8000, "60 MB is not downloaded");

    const slow = await customerWithDomain("slow");
    await pointAtSite(slow.host);
    await site.set(slow.host, WELL_KNOWN, { hang: true });
    started = Date.now();
    assert.equal((await checkNow(slow.client, slow.domainId, "file")).error, "https-timeout");
    assert.ok(Date.now() - started < 20_000, "the time limit holds");

    const health = await fetch(`${TEST.appUrl}/api/health`);
    assert.equal(health.status, 200);
  });

  test("a certificate for another name is not accepted", async () => {
    const customer = await customerWithDomain("tls");
    await site.tls(customer.host, "mismatch");
    await publishFile(customer.host, customer.value);
    assert.equal((await checkNow(customer.client, customer.domainId, "file")).error, "tls");
    assert.equal((await domainRow(customer.domainId)).status, "PENDING");
  });
});

// ----------------------------------------------------------------- meta

describe("meta tag", { skip: needsNetwork() }, () => {
  test("a tag in the head of the home page verifies the domain", async () => {
    const customer = await customerWithDomain("meta");
    await publishMeta(customer.host, customer.value);
    assert.equal((await checkNow(customer.client, customer.domainId, "meta")).notice, "verified");
    const [proof] = await proofsOf(customer.domainId);
    assert.equal(proof.method, "meta");
    assert.equal(proof.evidence.finalUrl, `https://${customer.host}/`);
    assert.deepEqual(proof.evidence.found, [customer.value]);
    assert.ok(proof.evidence.tag.includes(customer.value));
  });

  test("a tag that a visitor could have placed does not count", async () => {
    const customer = await customerWithDomain("meta");
    await pointAtSite(customer.host);
    const tag = `<meta name="hackmywebsite-verification" content="${customer.value}">`;
    const html = { "content-type": "text/html; charset=utf-8" };
    const pages = {
      "in the body": `<!doctype html><html><head><title>Forum</title></head><body><div class="post">${tag}</div></body></html>`,
      "in a comment": `<!doctype html><html><head><!-- ${tag} --></head><body></body></html>`,
      "in a script": `<!doctype html><html><head><script>window.__DATA__={"posts":[{"title":"<meta name='hackmywebsite-verification' content='${customer.value}'>"}]}</script></head><body></body></html>`,
    };
    for (const [label, body] of Object.entries(pages)) {
      await site.set(customer.host, "/", { headers: html, body });
      assert.equal((await checkNow(customer.client, customer.domainId, "meta")).error, "meta-missing", label);
    }
    await site.set(customer.host, "/", { headers: html, body: `<html><head><meta name="hackmywebsite-verification" content="hmw-verify=${"0".repeat(40)}"></head></html>` });
    assert.equal((await checkNow(customer.client, customer.domainId, "meta")).error, "meta-mismatch");
    assert.equal((await domainRow(customer.domainId)).status, "PENDING");

    // The attribute order a CMS happens to print does not matter.
    await site.set(customer.host, "/", { headers: html, body: `<html><head><meta content="${customer.value}" name="hackmywebsite-verification"></head><body></body></html>` });
    assert.equal((await checkNow(customer.client, customer.domainId, "meta")).notice, "verified");
  });

  test("the home page is read from the www form when the domain gives no answer over HTTPS", async () => {
    const customer = await customerWithDomain("fallback");
    await pointAtSite(customer.host);
    await site.tls(customer.host, "mismatch");
    await publishMeta(`www.${customer.host}`, customer.value);
    assert.equal((await checkNow(customer.client, customer.domainId, "meta")).notice, "verified");
    const [proof] = await proofsOf(customer.domainId);
    assert.equal(proof.evidence.finalUrl, `https://www.${customer.host}/`);
    assert.deepEqual({ from: proof.evidence.fallback.from, kind: proof.evidence.fallback.kind }, { from: `https://${customer.host}/`, kind: "tls" });
  });
});

test("the network tests ran against the fake DNS server and the fake HTTPS site", () => {
  assert.ok(network.ready, network.reason);
  assert.match(PUBLISH_VALUE.source, /hmw-verify/);
});
