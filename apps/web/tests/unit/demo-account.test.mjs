// The shared demo account (https://hackmywebsite.ai/demo): everyone who has its name and password may look at
// everything and change nothing. These tests hold the second half: a new form or API route of the portal that
// forgets the demo account fails here.

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DEMO_EMAIL, DEMO_READ_ONLY_PATH, DEMO_USERNAME, demoCredentialsOk, isDemoEmail } from "../../src/lib/demo-account-core.ts";
import { staffRoleFor } from "../../src/lib/staff-roles.ts";

const src = path.join(path.dirname(fileURLToPath(import.meta.url)), "../../src");
const source = (file) => fs.readFileSync(path.join(src, file), "utf8");
/** Every file below a folder of src, as "app/api/chat/route.ts". */
const filesIn = (folder) =>
  fs
    .readdirSync(path.join(src, folder), { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && /\.tsx?$/.test(entry.name))
    .map((entry) => path.relative(src, path.join(entry.parentPath, entry.name)).replaceAll("\\", "/"));

test("a wrong name, a wrong password and anything that is not text are refused", () => {
  assert.equal(demoCredentialsOk(DEMO_USERNAME, "not the password"), false);
  assert.equal(demoCredentialsOk(DEMO_USERNAME, ""), false);
  assert.equal(demoCredentialsOk(DEMO_USERNAME, "x".repeat(5000)), false);
  assert.equal(demoCredentialsOk("admin", "not the password"), false);
  for (const value of [undefined, null, 1, {}, ["demo"]]) {
    assert.equal(demoCredentialsOk(value, value), false);
    assert.equal(demoCredentialsOk(DEMO_USERNAME, value), false);
  }
});

test("the address of the demo account is compared without case or spaces, and whole", () => {
  assert.ok(isDemoEmail(DEMO_EMAIL) && isDemoEmail(` ${DEMO_EMAIL.toUpperCase()} `));
  for (const other of [null, undefined, "", "demo", `x${DEMO_EMAIL}`, `${DEMO_EMAIL}.test`]) assert.equal(isDemoEmail(other), false);
});

test("the demo account is never staff, whatever the lists say", () => {
  const everywhere = { ADMIN_EMAILS: DEMO_EMAIL, OPS_EMAILS: ` ${DEMO_EMAIL.toUpperCase()}`, SUPPORT_EMAILS: `someone@example.test,${DEMO_EMAIL}` };
  assert.equal(staffRoleFor(DEMO_EMAIL, everywhere), null);
  assert.equal(staffRoleFor(` ${DEMO_EMAIL.toUpperCase()} `, everywhere), null);
  assert.equal(staffRoleFor("someone@example.test", everywhere), "SUPPORT", "the others on the list keep their role");
});

test("every form of the portal refuses the demo account", () => {
  const forms = [...filesIn("app/(portal)"), ...filesIn("components/portal")].filter((file) => /["']use server["']/.test(source(file)));
  assert.ok(forms.length >= 6, `the forms were found: ${forms}`);
  for (const file of forms) {
    assert.match(source(file), /\brequireWriter\(\)/, `${file} asks requireWriter()`);
    assert.doesNotMatch(source(file), /\b(requireUser|getSessionUser)\(\)/, `${file} has no form that lets the demo account through`);
  }
});

test("every API route that changes something for the signed-in account refuses the demo account", () => {
  // What a demo visitor may do: ask the public chat a question, and keep their own sign-in alive. A sealed report
  // opens with its own link and code, and the demo account has none.
  const allowed = ["app/api/chat/route.ts", "app/api/session/route.ts", "app/api/delivery/[token]/route.ts"];
  const routes = filesIn("app/api").filter((file) => /export async function (POST|PUT|PATCH|DELETE)\b/.test(source(file)) && /\b(getSessionUser|requireUser|currentSession)\(\)/.test(source(file)));
  assert.ok(routes.includes("app/api/report-key/route.ts"), `the routes were found: ${routes}`);
  for (const file of routes) if (!allowed.includes(file)) assert.match(source(file), /\bisDemoEmail\(user\.email\)/, `${file} refuses the demo account`);
});

test("a refused form lands on a page whose line says why", () => {
  const address = new URL(DEMO_READ_ONLY_PATH, "https://hackmywebsite.ai");
  assert.equal(address.pathname, "/dashboard");
  assert.match(source("components/portal/demo-banner.tsx"), new RegExp(`get\\("demo"\\) === "${address.searchParams.get("demo")}"`));
});
