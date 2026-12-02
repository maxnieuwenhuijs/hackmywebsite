// Access control of the operations console (contract D24, D25).
//
// The route list comes from the filesystem, so a new admin page or route handler is
// covered the moment it is created. Every one of them is requested:
//   - signed out
//   - as a signed-in customer
//   - with a forged partial-render request, which asks Next.js for the page WITHOUT its
//     layout. A guard that only lives in admin/layout.tsx does not stop that request.
// None of those may return a single byte of admin data.

import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { disconnect, prisma } from "../support/db.mjs";
import { APP_ENV, TEST } from "../support/env.mjs";
import { createCustomer, uniqueEmail } from "../support/factories.mjs";
import { Client, waitForApp } from "../support/http.mjs";
import {
  adminClient,
  captureForms,
  createAdminFixtures,
  customerClient,
  forgedGet,
  forgedTrees,
  found,
  getPage,
  headings,
  listAdminActions,
  listAdminRoutes,
  replayForm,
  resolveRoute,
} from "../support/admin.mjs";

const routes = listAdminRoutes();
const REDIRECT = [302, 303, 307, 308];

let fixtures;
let admin;
let customer;
let anonymous;

before(async () => {
  await waitForApp();
  fixtures = await createAdminFixtures();
  admin = await adminClient();
  customer = await customerClient();
  anonymous = new Client();
});

after(async () => {
  await fixtures?.cleanup().catch((error) => console.error("fixture cleanup failed", error));
  await disconnect();
});

test("the admin routes are read from the filesystem", () => {
  const patterns = routes.map((route) => route.pattern);
  assert.ok(routes.length >= 9, `expected the whole console, found ${routes.length} routes`);
  for (const expected of ["/admin", "/admin/customers", "/admin/audit", "/admin/egress", "/admin/abuse"]) {
    assert.ok(patterns.includes(expected), `${expected} is in the list`);
  }
});

test("control: a forged partial-render request really renders a page without the admin layout", async () => {
  // As an admin, so the page is allowed to render. The point: the response holds the
  // page's data but not the shell that admin/layout.tsx wraps around it. If this control
  // ever fails, Next.js changed its protocol and the forged checks below prove nothing.
  const path = `/admin/customers?q=${encodeURIComponent(fixtures.markers.email)}`;
  const trees = forgedTrees("/admin/customers");
  for (const tree of trees) {
    const response = await forgedGet(admin, path, tree);
    assert.equal(response.status, 200, tree.label);
    assert.match(response.type, /text\/x-component/, `${tree.label}: a React server payload, not a document`);
    assert.ok(response.body.includes(fixtures.markers.email), `${tree.label}: the page rendered its data`);
    assert.ok(!response.body.includes("Staff only."), `${tree.label}: the layout's shell did not render`);
  }
});

/** Everything a non-admin response must not contain: fixture data, and the page's own heading. */
function leaks(body, adminHeadings) {
  const problems = [];
  const data = found(body, fixtures.markers);
  if (data.length) problems.push(`contains admin data (${data.join(", ")})`);
  const shown = headings(body).filter((heading) => heading !== "404");
  const rendered = shown.filter((heading) => adminHeadings.includes(heading) || heading === "(h1 with nested content)");
  if (rendered.length) problems.push(`rendered the page (heading "${rendered[0]}")`);
  else if (shown.length) problems.push(`rendered a heading ("${shown[0]}")`);
  return problems;
}

/** Routes of the admin area itself. For these the fixtures are complete, so an admin must get a 200. */
const OWN_AREA = /^\/admin(\/(customers|audit|egress|abuse)(\/|$)|$)/;

for (const route of routes) {
  test(`${route.pattern} gives nothing to a signed-out visitor, a customer or a forged request`, async (t) => {
    const resolved = resolveRoute(route.pattern, fixtures);
    assert.ok(resolved, `no fixture for the dynamic segment of ${route.pattern}: add one to resolveRoute() in tests/support/admin.mjs`);
    const problems = [];

    if (route.kind === "route" && !route.methods.includes("GET")) {
      // A handler without GET: every method it exports must refuse a caller without a body.
      for (const method of route.methods) {
        const signedOut = await anonymous.fetch(resolved.path, { method, headers: { origin: TEST.appUrl } });
        if (!REDIRECT.includes(signedOut.status) && signedOut.status !== 401) problems.push(`signed out ${method}: status ${signedOut.status}`);
        const asCustomer = await customer.fetch(resolved.path, { method, headers: { origin: TEST.appUrl } });
        if (asCustomer.status !== 404) problems.push(`customer ${method}: status ${asCustomer.status}`);
      }
      assert.deepEqual(problems, [], `${route.file}\n  ${problems.join("\n  ")}`);
      return;
    }

    // What an admin sees: the page works, and its heading tells us what "rendered" looks like.
    const asAdmin = await getPage(admin, resolved.path);
    const adminBody = asAdmin.html;
    const adminHeadings = route.kind === "page" ? headings(adminBody) : [];
    if (asAdmin.status !== 200) {
      // A detail route of another area can need a record these fixtures do not have (an uploaded
      // document, for example). Then "not found" for the admin is fine, and the refusals below still count.
      const needsOwnFixture = !OWN_AREA.test(route.pattern) && route.pattern.includes("[") && asAdmin.status === 404;
      if (needsOwnFixture) t.diagnostic(`${route.pattern}: the admin got a 404 for the fixture id, so only the refusals were checked`);
      else problems.push(`admin: status ${asAdmin.status} (expected 200)`);
    }
    if (route.kind === "page" && asAdmin.status === 200 && adminHeadings.length === 0) problems.push("admin: the page has no <h1>");

    // Signed out: to the login page.
    const signedOut = await anonymous.fetch(resolved.path);
    const signedOutBody = await signedOut.text();
    if (!REDIRECT.includes(signedOut.status) || !/\/login/.test(signedOut.headers.get("location") || "")) {
      problems.push(`signed out: status ${signedOut.status}, location ${signedOut.headers.get("location")} (expected a redirect to /login)`);
    }
    for (const problem of leaks(signedOutBody, adminHeadings)) problems.push(`signed out: ${problem}`);

    // A customer: the console does not exist.
    const asCustomer = await customer.fetch(resolved.path);
    const customerBody = await asCustomer.text();
    if (asCustomer.status !== 404) problems.push(`customer: status ${asCustomer.status} (expected 404)`);
    for (const problem of leaks(customerBody, adminHeadings)) problems.push(`customer: ${problem}`);

    // Forged partial-render requests: the page is asked for without its layout.
    if (route.kind === "page") {
      for (const tree of forgedTrees(route.pattern, resolved.params)) {
        for (const [who, client] of [["signed out", anonymous], ["customer", customer]]) {
          const forged = await forgedGet(client, resolved.path, tree);
          for (const problem of leaks(forged.body, adminHeadings)) problems.push(`forged request, ${who}, ${tree.label}: ${problem}`);
        }
      }
    }

    assert.deepEqual(problems, [], `${route.file}\n  ${problems.join("\n  ")}`);
  });
}

test("every admin server action calls requireAdmin() as its first statement", () => {
  const actions = listAdminActions();
  assert.ok(actions.length > 0, "found the admin server actions");
  const unguarded = actions
    .filter((action) => {
      const open = action.body.indexOf("{", action.body.indexOf(")"));
      const first = action.body.slice(open + 1).replace(/^(?:\s|\/\/[^\n]*\n|\/\*[\s\S]*?\*\/)*/, "");
      return !/^(?:(?:const|let)\s+[\w{}\s,:]+=\s*)?await\s+requireAdmin\(\)/.test(first);
    })
    .map((action) => `${action.file}: ${action.name}`);
  assert.deepEqual(unguarded, [], `actions that do not start with requireAdmin():\n  ${unguarded.join("\n  ")}`);
});

test("an admin's form, replayed with other cookies, is refused: signed out to /login, a customer gets a 404", async () => {
  // Forms are captured from every page an admin can open, then posted again with the
  // cookies of a signed-out visitor and of a customer. Only forms that point at this
  // test's own rows (or at no row) are replayed, so nobody else's test data is touched.
  const ownIds = new Set(
    [
      fixtures.customer.user.id,
      fixtures.customer.domain.id,
      fixtures.pendingDomain.id,
      fixtures.run.id,
      fixtures.payment.id,
      fixtures.mail.id,
      fixtures.worker.id,
      fixtures.pool.id,
      fixtures.ticket.id,
    ].filter(Boolean),
  );
  const looksLikeId = (value) => /^(c[a-z0-9]{20,30}|report_[0-9a-f-]{36})$/.test(value);
  const problems = [];
  let replayed = 0;

  for (const route of routes.filter((item) => item.kind === "page")) {
    const resolved = resolveRoute(route.pattern, fixtures);
    if (!resolved) continue;
    let forms;
    try {
      forms = await captureForms(admin, resolved.path);
    } catch {
      continue; // the page itself is reported by the route test above
    }
    for (const form of forms.filter((item) => item.isAction)) {
      // Signing out is open to everyone, and replaying it would sign this test's customer out.
      if (/Sign out/.test(form.html)) continue;
      const ids = form.fields.filter(([name, value]) => !name.startsWith("$ACTION") && looksLikeId(value)).map(([, value]) => value);
      if (ids.some((id) => !ownIds.has(id))) continue;
      const label = `${resolved.path} form with fields [${form.fields.map(([name]) => name).filter((name) => !name.startsWith("$ACTION")).join(", ")}]`;
      replayed += 1;

      const signedOut = await replayForm(anonymous, form);
      if (!REDIRECT.includes(signedOut.status) || !/\/login/.test(signedOut.location || "")) {
        problems.push(`${label}: signed out got status ${signedOut.status}, location ${signedOut.location}`);
      }
      const asCustomer = await replayForm(customer, form);
      if (asCustomer.status !== 404) problems.push(`${label}: customer got status ${asCustomer.status}`);
      const leaked = found(`${signedOut.body}\n${asCustomer.body}`, fixtures.markers);
      if (leaked.length) problems.push(`${label}: the refusal contains admin data (${leaked.join(", ")})`);
    }
  }

  assert.ok(replayed > 0, "at least one admin form was replayed");
  assert.deepEqual(problems, [], problems.join("\n  "));
});

test("an address on ADMIN_EMAILS is an admin from its first sign-in, even when the stored role says USER", async () => {
  const client = new Client();
  await client.loginAs(TEST.secondAdminEmail);
  const user = await prisma.user.findUniqueOrThrow({ where: { email: TEST.secondAdminEmail } });
  // What the magic-link path left behind before the fix: a listed address stored as a plain USER.
  await prisma.user.update({ where: { id: user.id }, data: { role: "USER" } });

  const response = await client.get("/admin");
  assert.equal(response.status, 200, "the console opens");
  assert.ok(headings(await response.text()).length > 0);
  const healed = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
  assert.equal(healed.role, "ADMIN", "the stored role was corrected");
});

test("an address that is not on ADMIN_EMAILS has no access, even when the stored role says ADMIN", async () => {
  // The same situation as removing an admin from the list while their session lives on.
  const email = uniqueEmail("former-admin");
  const client = new Client();
  await client.loginAs(email);
  const user = await prisma.user.findUniqueOrThrow({ where: { email } });
  await prisma.user.update({ where: { id: user.id }, data: { role: "ADMIN" } });

  const response = await client.fetch("/admin");
  assert.equal(response.status, 404, "the console does not exist for them");
  const forged = await forgedGet(client, "/admin/customers", forgedTrees("/admin/customers").at(-1));
  assert.deepEqual(found(forged.body, fixtures.markers), [], "and a forged request gets no data");
  const corrected = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
  assert.equal(corrected.role, "USER", "the stored role was corrected");

  const dashboard = await client.get("/dashboard");
  assert.equal(dashboard.status, 200, "the customer portal still works");
  assert.ok(!(await dashboard.text()).includes('href="/admin"'), "without an Admin link");
  await prisma.user.delete({ where: { id: user.id } });
});

test("a session whose account was deleted is signed out", async () => {
  const { user } = await createCustomer();
  const client = new Client();
  await client.loginAs(user.email);
  await prisma.user.delete({ where: { id: user.id } });
  const response = await client.fetch("/admin");
  assert.ok(REDIRECT.includes(response.status), `status ${response.status}`);
  assert.match(response.headers.get("location") || "", /\/login/);
});

test("the dev admin does not exist when its switch is off", async () => {
  // The stack runs with ALLOW_DEV_ADMIN=0, like production.
  const page = await anonymous.fetch("/dev-login");
  assert.equal(page.status, 404, "/dev-login");

  const login = await anonymous.fetch("/api/dev/login", { method: "POST", headers: { origin: TEST.appUrl } });
  assert.equal(login.status, 404, "POST /api/dev/login");
  assert.equal((login.headers.getSetCookie?.() || []).filter((line) => line.startsWith("hmw_dev_admin=")).length, 0, "no cookie is issued");

  const logout = await anonymous.fetch("/api/dev/logout", { method: "POST", headers: { origin: TEST.appUrl } });
  assert.equal(logout.status, 404, "POST /api/dev/logout");
});

test("a correctly signed dev admin cookie opens nothing when the switch is off", async () => {
  const secret = APP_ENV.DEV_ADMIN_SECRET || APP_ENV.AUTH_SECRET;
  assert.ok(secret, "the stack has a signing secret, so this cookie would be valid with the switch on");
  const expiresAt = Date.now() + 60 * 60 * 1000;
  const payload = `admin.${expiresAt}`;
  const token = `${payload}.${createHmac("sha256", secret).update(payload).digest("hex")}`;

  const client = new Client();
  client.cookies.set("hmw_dev_admin", token);
  const page = await client.fetch("/admin");
  assert.ok(REDIRECT.includes(page.status), `GET /admin answered ${page.status}`);
  assert.match(page.headers.get("location") || "", /\/login/);
  const forged = await forgedGet(client, "/admin/customers", forgedTrees("/admin/customers").at(-1));
  assert.deepEqual(found(forged.body, fixtures.markers), []);
  assert.deepEqual(headings(forged.body), []);
});

test("the console tells staff which development switches are active", async () => {
  const html = await (await admin.get("/admin")).text();
  const banner = html.match(/data-dev-banner[^>]*>([\s\S]*?)<\/div>/)?.[1] || "";
  // The stack keeps the dev sign-in and the local payment provider on.
  assert.match(banner, /ALLOW_DEV_LOGIN/);
  assert.match(banner, /ALLOW_DEV_PAYMENTS/);
  assert.ok(!banner.includes("ALLOW_DEV_ADMIN"), "a switch that is off is not listed");
});
