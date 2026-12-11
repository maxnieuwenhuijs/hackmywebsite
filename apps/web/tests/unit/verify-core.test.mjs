// The rules of ownership verification that need no database and no network:
// which hosts are accepted, which addresses are public, which mailbox may get a
// code, how a published value is recognised.

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  CODE_DIGITS,
  MAILBOX_LONG_PAUSE_AT,
  MAILBOX_LONG_PAUSE_HOURS,
  MAILBOX_PAUSE_MINUTES,
  MAILBOX_WRONG_TRIES_PER_DAY,
  OTHER_CODE_SENDS_PER_DAY,
  OTHER_CODE_SENDS_PER_HOUR,
  OWNER_CODE_SENDS_PER_HOUR,
  REJECTION_CHANNELS,
  STATEMENT_VALIDITY,
  STATEMENT_VERSION,
  blockedAddresses,
  canonicalJson,
  checkFacts,
  checkHost,
  cleanFileName,
  codeRequestRefusal,
  detectDocumentType,
  evidenceHash,
  extractMetaValues,
  fileMatches,
  generateCode,
  hashCode,
  isMailProviderDomain,
  isPublicAddress,
  isPublicSuffix,
  registeredDomain,
  isRejectionChannel,
  isReviewChannel,
  legacyAuthorizationLetter,
  legacyStatementBody,
  metaMatches,
  normalizeCode,
  parseRoleMailbox,
  parseSignerFields,
  pauseAfterWrongTry,
  proofScope,
  publishValue,
  redirectAllowed,
  safeEqual,
  statementVersionOf,
  txtMatches,
  validUntilFrom,
} from "../../src/lib/verification-core.ts";
import { publishValueFor } from "../support/verify-stack.mjs";

const host = (input, options) => {
  const result = checkHost(input, options);
  return result.ok ? result.host : `refused:${result.reason}`;
};

test("a hostname or URL is reduced to the host we verify, without www", () => {
  assert.equal(host("example.com"), "example.com");
  assert.equal(host("  Example.COM  "), "example.com");
  assert.equal(host("www.example.com"), "example.com");
  assert.equal(host("https://www.example.com/shop?x=1#top"), "example.com");
  assert.equal(host("http://example.com"), "example.com");
  assert.equal(host("example.com."), "example.com");
  assert.equal(host("shop.example.co.uk"), "shop.example.co.uk");
  assert.equal(host("user:pass@example.com"), "example.com");
});

test("international names are stored in their punycode form", () => {
  assert.equal(host("münchen.de"), "xn--mnchen-3ya.de");
  assert.equal(host("xn--mnchen-3ya.de"), "xn--mnchen-3ya.de");
  assert.equal(host("ｅｘａｍｐｌｅ.com"), "example.com");
});

test("IP literals are refused in every spelling (D5)", () => {
  for (const input of ["127.0.0.1", "8.8.8.8", "2130706433", "0x7f.1", "127.1", "017700000001", "1.1.1.1.", "[::1]", "[2001:db8::1]", "[::ffff:127.0.0.1]", "http://10.0.0.5/"]) {
    assert.equal(host(input), "refused:ip", input);
  }
});

test("single labels and local names are refused (D5)", () => {
  for (const input of ["localhost", "intranet", "db", "metadata", "com", "www.com"]) {
    assert.equal(host(input), "refused:single-label", input);
  }
  for (const input of ["foo.localhost", "printer.local", "x.internal", "x.lan", "x.home", "x.corp", "nas.home.arpa", "x.onion", "x.example", "x.invalid", "host.localdomain"]) {
    assert.equal(host(input), "refused:local", input);
  }
});

test("the reserved .test zone is accepted only where a local deployment asks for it", () => {
  assert.equal(host("site.e2e.test"), "refused:local");
  assert.equal(host("site.e2e.test", { allowTestTld: true }), "site.e2e.test");
  assert.equal(host("foo.localhost", { allowTestTld: true }), "refused:local");
});

test("bare public suffixes are refused, names under them are not (D5)", () => {
  for (const input of ["co.uk", "www.co.uk", "com.au", "co.jp", "ac.nz", "me.uk", "github.io", "herokuapp.com", "vercel.app", "s3.amazonaws.com"]) {
    assert.equal(host(input), "refused:suffix", input);
  }
  assert.equal(host("example.co.uk"), "example.co.uk");
  assert.equal(host("somebody.github.io"), "somebody.github.io");
  assert.equal(isPublicSuffix("example.com"), false);
  assert.equal(isPublicSuffix("com"), true);
});

test("the registered domain of a name", () => {
  assert.equal(registeredDomain("_hackmywebsite.example.nl"), "example.nl");
  assert.equal(registeredDomain("_hackmywebsite.shop.example.co.uk"), "example.co.uk");
  assert.equal(registeredDomain("_hackmywebsite.site.github.io"), "site.github.io");
  assert.equal(registeredDomain("example.nl"), "example.nl");
  assert.equal(registeredDomain("co.uk"), null);
  assert.equal(registeredDomain("nl"), null);
});

test("government and military zones are refused (D5)", () => {
  for (const input of ["agency.gov", "www.army.mil", "example.gov.uk", "gov.uk", "sub.site.mil.br", "ministerio.gob.es", "service.gouv.fr", "x.govt.nz"]) {
    assert.equal(host(input), "refused:government", input);
  }
  // A name that only contains the letters is fine.
  assert.equal(host("govtech.com"), "govtech.com");
  assert.equal(host("gov.example.com"), "gov.example.com");
});

test("ports, junk and oversized names are refused with a reason", () => {
  assert.equal(host("example.com:8443"), "refused:port");
  assert.equal(host("https://example.com:8443/app"), "refused:port");
  assert.equal(host("https://example.com:443/"), "example.com");
  assert.equal(host(""), "refused:empty");
  assert.equal(host("   "), "refused:empty");
  assert.equal(host(null), "refused:empty");
  for (const input of ["exa mple.com", "example.com,evil.com", "exa_mple.com", "-example.com", "example-.com", "a..b.com", "ftp://example.com", "javascript:alert(1)", "example.c", "example.123", "https://"]) {
    assert.equal(host(input), "refused:invalid", input);
  }
  assert.equal(host(`${"a".repeat(60)}.${"b".repeat(60)}.${"c".repeat(60)}.${"d".repeat(20)}.com`), "refused:too-long");
  assert.equal(host(`${"a".repeat(64)}.com`), "refused:invalid");
});

test("only addresses that are routable on the public internet count as public (D5)", () => {
  const blocked = [
    "0.0.0.0", "10.0.0.1", "10.255.255.255", "100.64.0.1", "100.100.100.200", "127.0.0.1", "127.0.0.2", "169.254.169.254",
    "172.16.0.1", "172.31.255.255", "192.0.0.192", "192.0.2.10", "192.168.1.1", "198.18.0.1", "198.51.100.7", "203.0.113.9",
    "224.0.0.1", "240.0.0.1", "255.255.255.255",
    "::", "::1", "::ffff:127.0.0.1", "::ffff:8.8.8.8", "0:0:0:0:0:ffff:7f00:1", "64:ff9b::7f00:1", "fc00::1", "fd00:ec2::254",
    "fe80::1", "fe80::1%eth0", "ff02::1", "2001:db8::1", "2001::1", "2002:7f00:1::", "3fff::1", "100::1",
    "", "example.com", "1.2.3", "999.1.1.1",
  ];
  for (const address of blocked) assert.equal(isPublicAddress(address), false, address || "(empty)");
  for (const address of ["8.8.8.8", "1.1.1.1", "172.15.0.1", "172.32.0.1", "100.63.255.255", "100.128.0.1", "192.0.1.1", "198.17.0.1", "198.20.0.1", "223.255.255.254", "2606:4700:4700::1111", "2a00:1450:4001:81b::200e", "2001:4860:4860::8888"]) {
    assert.equal(isPublicAddress(address), true, address);
  }
});

test("a test stack can allow one exact loopback address without opening the rest", () => {
  assert.deepEqual(blockedAddresses(["8.8.8.8", "127.0.0.1", "127.0.0.2", "10.0.0.1"], ["127.0.0.1"]), ["127.0.0.2", "10.0.0.1"]);
  assert.deepEqual(blockedAddresses(["8.8.8.8"]), []);
  assert.deepEqual(blockedAddresses(["127.0.0.1"]), ["127.0.0.1"]);
});

test("a code goes to one role mailbox at the exact host and nowhere else (D1)", () => {
  for (const role of ["admin", "administrator", "hostmaster", "postmaster", "webmaster", "security", "abuse"]) {
    const result = parseRoleMailbox(`${role}@example.com`, "example.com");
    assert.deepEqual(result, { ok: true, mailbox: `${role}@example.com`, local: role });
  }
  assert.deepEqual(parseRoleMailbox("  Security@Example.COM ", "example.com"), { ok: true, mailbox: "security@example.com", local: "security" });

  const refused = (input, hostname = "example.com") => {
    const result = parseRoleMailbox(input, hostname);
    return result.ok ? "accepted" : result.reason;
  };
  for (const input of ["anyone@example.com", "info@example.com", "ceo@example.com", "security+me@example.com", "admin.x@example.com", "securitY2@example.com"]) {
    assert.equal(refused(input), "role", input);
  }
  for (const input of ["security@sub.example.com", "security@notexample.com", "security@example.com.evil.com", "security@evil.com"]) {
    assert.equal(refused(input), "host", input);
  }
  for (const input of [
    "a@evil.com,security@example.com",
    "a@evil.com security@example.com",
    "a@evil.com;security@example.com",
    "a@b@example.com",
    "@example.com",
    "security@",
    "Security <security@example.com>",
    "<security@example.com>",
    '"security"@example.com',
    "security@example.com\nbcc:a@evil.com",
    "",
    null,
  ]) {
    assert.equal(refused(input), "invalid", String(input));
  }
});

test("a mailbox typed with an international domain matches the punycode host", () => {
  assert.deepEqual(parseRoleMailbox("security@münchen.de", "xn--mnchen-3ya.de"), { ok: true, mailbox: "security@xn--mnchen-3ya.de", local: "security" });
});

test("the publish value is stable per domain, differs per domain and changes only with the version (D2)", () => {
  const first = publishValue("clxdomain0001", 1);
  assert.match(first, /^hmw-verify=[0-9a-f]{40}$/);
  assert.equal(publishValue("clxdomain0001", 1), first);
  assert.notEqual(publishValue("clxdomain0002", 1), first);
  assert.notEqual(publishValue("clxdomain0001", 2), first);
});

test("the test helper derives the same publish value as the app", () => {
  assert.equal(publishValueFor({ id: "clxdomain0001", verificationVersion: 3 }), publishValue("clxdomain0001", 3));
});

test("a TXT record must equal the value exactly", () => {
  const value = publishValue("d1", 1);
  assert.equal(txtMatches([[value]], value), true);
  assert.equal(txtMatches([["v=spf1 -all"], [value]], value), true);
  assert.equal(txtMatches([[value.slice(0, 20), value.slice(20)]], value), true, "chunks of one record are joined");
  assert.equal(txtMatches([[`"${value}"`]], value), true, "quotes pasted into the record are tolerated");
  assert.equal(txtMatches([[`${value} extra`]], value), false);
  assert.equal(txtMatches([[`prefix ${value}`]], value), false);
  assert.equal(txtMatches([[publishValue("d2", 1)]], value), false);
  assert.equal(txtMatches([], value), false);
});

test("the file must contain the value on a line of its own", () => {
  const value = publishValue("d1", 1);
  assert.equal(fileMatches(value, value), true);
  assert.equal(fileMatches(`\uFEFF${value}\r\n`, value), true);
  assert.equal(fileMatches(`${publishValue("other", 1)}\n${value}\n`, value), true, "two accounts can share one file");
  assert.equal(fileMatches(`<html><body>${value}</body></html>`, value), false);
  assert.equal(fileMatches(`${value}x`, value), false);
  assert.equal(fileMatches("", value), false);
});

test("the meta tag counts only inside the document head", () => {
  const value = publishValue("d1", 1);
  const tag = `<meta name="hackmywebsite-verification" content="${value}">`;
  const ok = (html) => metaMatches(html, value);

  assert.equal(ok(`<!doctype html><html><head><title>x</title>${tag}</head><body></body></html>`), true);
  assert.equal(ok(`<html><head><meta content="${value}" name="hackmywebsite-verification"></head></html>`), true, "attribute order is free");
  assert.equal(ok(`<head><meta name='hackmywebsite-verification' content='${value}' /></head>`), true, "single quotes and self-closing");
  assert.equal(ok(`<head><meta name=hackmywebsite-verification content=${value}></head>`), true, "unquoted attributes");
  assert.equal(ok(`<head><META\n  NAME="HackMyWebsite-Verification"\n  CONTENT="${value}"\n></head>`), true, "case and newlines");
  assert.equal(ok(`<head><meta name="hackmywebsite-verification" content="${value.replace("=", "&#61;")}"></head>`), true, "entities are decoded");
  assert.equal(ok(`<head><meta charset="utf-8"><link rel="stylesheet" href="/a.css"><style>p{}</style>${tag}</head>`), true);

  assert.equal(ok(`<html><head></head><body>${tag}</body></html>`), false, "body");
  assert.equal(ok(`<html><head></head><body><div class="bio">${tag}</div></body></html>`), false, "user content in the body");
  assert.equal(ok(`<head><!-- ${tag} --></head>`), false, "comment");
  assert.equal(ok(`<head><!-- ${tag}`), false, "unterminated comment");
  assert.equal(ok(`<head><script>var posts=[{"t":"<meta name='hackmywebsite-verification' content='${value}'>"}]</script></head>`), false, "script text");
  assert.equal(ok(`<head><style>/* ${tag} */</style></head>`), false, "style text");
  assert.equal(ok(`<head><title>${tag}</title></head>`), false, "title text");
  assert.equal(ok(`<head><noscript>${tag}</noscript></head>`), false, "noscript");
  assert.equal(ok(`<div>hello</div>${tag}`), false, "the head ends at the first body element");
  assert.equal(ok(`<head><meta data-name="hackmywebsite-verification" content="${value}"></head>`), false, "another attribute that ends in name");
  assert.equal(ok(`<head><meta name="hackmywebsite-verification" content="${publishValue("d2", 1)}"></head>`), false, "another account's value");
  assert.equal(ok(`&lt;meta name=&quot;hackmywebsite-verification&quot; content=&quot;${value}&quot;&gt;`), false, "escaped text");

  assert.deepEqual(extractMetaValues(`<head>${tag}<meta name="hackmywebsite-verification" content="second"></head>`), [value, "second"]);
});

test("a redirect is followed only to the same host or its www form over https (D5)", () => {
  const allowed = (url) => redirectAllowed(new URL(url), "example.com");
  assert.equal(allowed("https://example.com/x"), true);
  assert.equal(allowed("https://www.example.com/.well-known/hackmywebsite-verification.txt"), true);
  assert.equal(allowed("https://EXAMPLE.com./x"), true);
  assert.equal(allowed("https://example.com:443/x"), true);
  for (const url of [
    "http://example.com/x",
    "https://evil.com/x",
    "https://example.com.evil.com/x",
    "https://sub.example.com/x",
    "https://example.com:8443/x",
    "https://user@example.com/x",
    "https://127.0.0.1/x",
    "https://[::1]/x",
    "http://169.254.169.254/latest/meta-data/",
    "ftp://example.com/x",
  ]) {
    assert.equal(allowed(url), false, url);
  }
});

test("codes are eight digits from a cryptographic source and are stored as a keyed hash (S4)", () => {
  assert.equal(CODE_DIGITS, 8);
  const seen = new Set();
  for (let index = 0; index < 500; index++) {
    const code = generateCode();
    assert.match(code, /^\d{8}$/);
    seen.add(code);
  }
  assert.ok(seen.size > 495, "500 codes are almost all different");

  assert.equal(normalizeCode(" 1234 5678 "), "12345678");
  assert.equal(normalizeCode("1234-5678"), "12345678");
  // Six digits, the old length, are refused like any other wrong length.
  for (const input of ["123456", "123 456", "1234567", "123456789", "abcdefgh", "", null, "1234567a", "１２３４５６７８"]) assert.equal(normalizeCode(input), null, String(input));

  const hash = hashCode("12345678", "domain-1", "pepper");
  assert.match(hash, /^[0-9a-f]{64}$/);
  assert.equal(hashCode("12345678", "domain-1", "pepper"), hash);
  assert.notEqual(hashCode("12345678", "domain-2", "pepper"), hash, "bound to the domain row");
  assert.notEqual(hashCode("12345678", "domain-1", "other"), hash, "keyed");
  assert.notEqual(hashCode("12345679", "domain-1", "pepper"), hash);
  assert.equal(safeEqual(hash, hash), true);
  assert.equal(safeEqual(hash, hash.slice(1)), false);
  assert.equal(safeEqual(hash, `${hash.slice(0, -1)}0`), hash.endsWith("0"));
  // Constant time: the comparison is crypto.timingSafeEqual, after a length check that reveals only the length of a hash.
  assert.match(String(safeEqual), /timingSafeEqual\(/);
});

test("the evidence hash does not depend on key order", () => {
  const a = { method: "dns", records: ["x", "y"], nested: { b: 1, a: 2 } };
  const b = { nested: { a: 2, b: 1 }, records: ["x", "y"], method: "dns" };
  assert.equal(canonicalJson(a), canonicalJson(b));
  assert.equal(evidenceHash(a), evidenceHash(b));
  assert.notEqual(evidenceHash(a), evidenceHash({ ...a, records: ["y", "x"] }));
  assert.match(evidenceHash(a), /^[0-9a-f]{64}$/);
  assert.equal(canonicalJson({ a: undefined, b: null }), '{"b":null}');
});

test("a proof covers the exact host and www for 90 days", () => {
  assert.deepEqual(proofScope("example.com").hosts, ["example.com", "www.example.com"]);
  const from = new Date("2026-01-01T00:00:00.000Z");
  assert.equal(validUntilFrom(from).toISOString(), "2026-04-01T00:00:00.000Z");
});

test("an uploaded authorization is typed by its first bytes, never by its name (D6)", () => {
  const bytes = (...values) => Uint8Array.from(values);
  assert.deepEqual(detectDocumentType(new TextEncoder().encode("%PDF-1.7\n...")), { ext: "pdf", contentType: "application/pdf" });
  assert.deepEqual(detectDocumentType(bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0)), { ext: "png", contentType: "image/png" });
  assert.deepEqual(detectDocumentType(bytes(0xff, 0xd8, 0xff, 0xe0)), { ext: "jpg", contentType: "image/jpeg" });
  assert.equal(detectDocumentType(new TextEncoder().encode("<html><script>alert(1)</script>")), null);
  assert.equal(detectDocumentType(new TextEncoder().encode("MZ\u0090\u0000")), null);
  assert.equal(detectDocumentType(bytes()), null);

  assert.equal(cleanFileName("C:\\Users\\me\\Signed letter (final).pdf"), "Signed letter _final_.pdf");
  assert.equal(cleanFileName("../../etc/passwd"), "passwd");
  assert.equal(cleanFileName('a"b\r\nc.pdf'), "a_b__c.pdf");
  assert.equal(cleanFileName(""), "document");
});

test("every signer field is required and checked", () => {
  const good = { name: "Dana Smith", title: "CTO", organisation: "Example BV", email: "Dana@Example.com", phone: "+31 20 123 4567" };
  assert.deepEqual(parseSignerFields(good), { ok: true, signer: { ...good, email: "dana@example.com" } });
  const field = (change) => {
    const result = parseSignerFields({ ...good, ...change });
    return result.ok ? "ok" : result.field;
  };
  assert.equal(field({ name: " " }), "name");
  assert.equal(field({ title: "" }), "title");
  assert.equal(field({ organisation: "x" }), "organisation");
  assert.equal(field({ email: "not-an-address" }), "email");
  assert.equal(field({ email: "a@b.com, c@d.com" }), "email");
  assert.equal(field({ phone: "call me" }), "phone");
  assert.equal(field({ phone: "12" }), "phone");
  assert.equal(parseSignerFields({ ...good, name: "Dana\u0000\n  Smith" }).signer.name, "Dana Smith");
});

test("review channels are a closed list", () => {
  for (const channel of ["phone", "email", "video", "in-person", "other"]) assert.equal(isReviewChannel(channel), true, channel);
  for (const channel of ["", "sms", "toString", "__proto__"]) assert.equal(isReviewChannel(channel), false, channel);
});

// The statement of today is a PDF (tests/unit/authorization-letter.test.mjs). Versions 1 and 2 were a text file.
test("the text file of version 2 named the target, the account and the reference", () => {
  const letter = legacyAuthorizationLetter({ host: "example.com", accountEmail: "owner@example.com", reference: "hmw-verify=abc", date: new Date("2026-12-02T10:00:00Z"), version: "2" });
  assert.match(letter, /Target: example\.com and www\.example\.com/);
  assert.match(letter, /account: owner@example\.com/);
  assert.match(letter, /Reference: hmw-verify=abc/);
  assert.match(letter, /Date of issue: 2026-12-02/);
  assert.match(letter, /valid for 90 days/);
});

test("rejection channels add 'no contact' to the review channels, and approval still needs real contact (D6)", () => {
  for (const channel of ["none", "phone", "email", "video", "in-person", "other"]) assert.equal(isRejectionChannel(channel), true, channel);
  for (const channel of ["", "sms", "toString", "__proto__"]) assert.equal(isRejectionChannel(channel), false, channel);
  assert.equal(isReviewChannel("none"), false, "an approval cannot rest on the document alone");
  assert.match(REJECTION_CHANNELS.none, /document itself/);
});

// ------------------------------------------------------- round C: role mailbox

test("mail-provider domains are recognised, their regional forms too, and ordinary sites are not (PORTAL-QA D23)", () => {
  for (const host of ["gmail.com", "googlemail.com", "icloud.com", "proton.me", "web.de", "ziggo.nl", "GMAIL.COM", "gmail.com."]) {
    assert.equal(isMailProviderDomain(host), true, host);
  }
  // The brands that exist under many country codes.
  for (const host of ["hotmail.com", "hotmail.fr", "outlook.com", "outlook.com.br", "yahoo.co.uk", "yahoo.de", "gmx.at", "gmx.net", "yandex.ru", "protonmail.com"]) {
    assert.equal(isMailProviderDomain(host), true, host);
  }
  // A subdomain, a look-alike or a company that merely has the word in its name runs its own mail.
  for (const host of ["example.com", "mail.example.com", "mygmail.com", "gmail.example.com", "shop.gmail.com", "hotmail.example.com", "outlook.example.co.uk", "yahoo.travel", "gmxservices.de"]) {
    assert.equal(isMailProviderDomain(host), false, host);
  }
});

test("ten wrong codes in 24 hours pause mailbox codes for 15 minutes, the third pause lasts a day, and nothing lasts a week (S4)", () => {
  assert.equal(MAILBOX_WRONG_TRIES_PER_DAY, 10);
  assert.equal(MAILBOX_PAUSE_MINUTES, 15);
  assert.equal(MAILBOX_LONG_PAUSE_AT, 3);
  assert.equal(MAILBOX_LONG_PAUSE_HOURS, 24);

  for (let wrongTries = 0; wrongTries < 10; wrongTries++) assert.equal(pauseAfterWrongTry({ wrongTries, pausesToday: 0 }), null, `${wrongTries} wrong codes`);
  assert.deepEqual(pauseAfterWrongTry({ wrongTries: 10, pausesToday: 0 }), { minutes: 15, long: false, first: true, number: 1 });
  // While the count stays at ten or more, every further wrong code starts a new pause.
  assert.deepEqual(pauseAfterWrongTry({ wrongTries: 11, pausesToday: 1 }), { minutes: 15, long: false, first: false, number: 2 });
  assert.deepEqual(pauseAfterWrongTry({ wrongTries: 12, pausesToday: 2 }), { minutes: 24 * 60, long: true, first: false, number: 3 });
  assert.deepEqual(pauseAfterWrongTry({ wrongTries: 13, pausesToday: 3 }), { minutes: 24 * 60, long: true, first: false, number: 4 });
  for (let pausesToday = 0; pausesToday < 10; pausesToday++) {
    assert.ok(pauseAfterWrongTry({ wrongTries: 10 + pausesToday, pausesToday }).minutes <= 24 * 60, "never longer than a day");
  }
});

test("an owner has five codes per hour of its own, everybody else shares three per hour and ten per 24 hours (S4)", () => {
  assert.equal(OWNER_CODE_SENDS_PER_HOUR, 5);
  assert.equal(OTHER_CODE_SENDS_PER_HOUR, 3);
  assert.equal(OTHER_CODE_SENDS_PER_DAY, 10);

  const owner = (mineLastHour, othersLastHour = 0, othersLastDay = 0) => codeRequestRefusal({ owner: true, mineLastHour, othersLastHour, othersLastDay });
  const other = (othersLastHour, othersLastDay) => codeRequestRefusal({ owner: false, mineLastHour: 0, othersLastHour, othersLastDay });
  assert.equal(owner(4), null);
  assert.equal(owner(5), "send-cap");
  assert.equal(owner(0, 3, 10), null, "what the others asked never counts against an owner");
  assert.equal(other(2, 9), null);
  assert.equal(other(3, 3), "host-cap", "three per hour");
  assert.equal(other(0, 10), "host-cap", "ten per 24 hours");
});

// ------------------------------------------------------- round C: the statement

test("new statements are version 3 and count the 90 days from the day we confirm them, as version 2 did", () => {
  assert.equal(STATEMENT_VERSION, "3");
  assert.equal(STATEMENT_VALIDITY[STATEMENT_VERSION], "90 days from the day we confirm it");
  assert.equal(STATEMENT_VALIDITY["2"], STATEMENT_VALIDITY["3"]);
});

test("a check that failed shows its facts and none of the English around them, so it reads the same in every language", () => {
  const file = "https://www.example.com/.well-known/hackmywebsite-verification.txt";
  for (const [detail, facts] of [
    [`${file} answered with status 403.`, `${file} · HTTP 403`],
    [`The file at ${file} does not contain the expected value on a line of its own.`, file],
    ["The head of https://example.com/ has no hackmywebsite-verification meta tag.", "https://example.com/"],
    ["The hackmywebsite-verification meta tag at https://example.com/ does not carry the expected value.", "https://example.com/"],
    ["The TXT lookup for _hackmywebsite.example.com failed (ESERVFAIL).", "_hackmywebsite.example.com · ESERVFAIL"],
    ["The A lookup for www.example.com failed (ETIMEOUT).", "www.example.com · ETIMEOUT"],
    ["The HTTPS certificate of example.com was not accepted (CERT_HAS_EXPIRED).", "example.com · CERT_HAS_EXPIRED"],
    ["Could not connect to example.com (ECONNREFUSED).", "example.com · ECONNREFUSED"],
    ["example.com resolves to 10.0.0.1, 10.0.0.2, which is not a public address.", "example.com · 10.0.0.1, 10.0.0.2"],
    ["The host redirects to http://example.com, which is not followed.", "http://example.com"],
    ["There is no TXT record at _hackmywebsite.example.com.", null],
    ["The TXT record at _hackmywebsite.example.com does not carry the expected value.", null],
    ["example.com has no address in the DNS.", null],
    ["The host did not answer in time.", null],
    ["The host redirects too many times.", null],
    ["", null],
  ]) {
    assert.equal(checkFacts(detail), facts, detail);
  }
});

test("a version 2 statement keeps its own words", () => {
  const letter = legacyAuthorizationLetter({ host: "example.com", accountEmail: "owner@example.com", reference: "hmw-verify=abc", date: new Date("2026-12-02T10:00:00Z"), version: "2" });
  const text = letter.replace(/\s+/g, " ");
  assert.match(letter, /^Statement version: 2$/m, "the signer can see which words they signed");
  assert.match(text, /This authorization is valid for 90 days from the day hackmywebsite\.ai confirms it with me, unless I withdraw it earlier in writing\./);
  assert.ok(!/date of signature/.test(letter), "not counted from the signature");
  // The record of an old request quotes the same declaration as one paragraph.
  for (const version of ["1", "2"]) {
    const file = legacyAuthorizationLetter({ host: "example.com", accountEmail: "owner@example.com", reference: "hmw-verify=abc", date: new Date("2026-12-02T10:00:00Z"), version });
    assert.ok(file.replace(/\s+/g, " ").includes(legacyStatementBody(version)), `version ${version}`);
  }
});

test("a version 1 statement keeps its own words, and a request without a version is version 1", () => {
  const letter = legacyAuthorizationLetter({ host: "example.com", accountEmail: "owner@example.com", reference: "hmw-verify=abc", date: new Date("2026-12-02T10:00:00Z"), version: "1" });
  assert.match(letter.replace(/\s+/g, " "), /This authorization is valid for 90 days from the date of signature, unless I withdraw it earlier in writing\./);
  assert.ok(!/Statement version/.test(letter), "version 1 had no version line");
  assert.equal(STATEMENT_VALIDITY["1"], "90 days from the date of signature");

  assert.equal(statementVersionOf(undefined), "1", "requests from before versions existed");
  assert.equal(statementVersionOf(null), "1");
  assert.equal(statementVersionOf("1"), "1");
  assert.equal(statementVersionOf("2"), "2");
  assert.equal(statementVersionOf("3"), "3");
  // An unknown version is read with the oldest words, which count from the earliest date.
  assert.equal(statementVersionOf("4"), "1");
  assert.equal(statementVersionOf("toString"), "1");
  assert.equal(statementVersionOf(2), "1", "only the stored text form counts");
});
