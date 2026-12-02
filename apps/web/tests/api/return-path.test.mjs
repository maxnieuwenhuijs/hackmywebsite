// A signed-out visitor who asks for a page is sent to the login page with that page
// remembered, and only with that page: src/proxy.ts tells the guards which page was
// asked for, and nothing a client sends can change it.

import { before, test } from "node:test";
import assert from "node:assert/strict";
import { Client, waitForApp } from "../support/http.mjs";

before(async () => {
  await waitForApp();
});

async function locationOf(path, headers = {}) {
  const response = await new Client().fetch(path, { headers });
  assert.ok([302, 303, 307].includes(response.status), `${path}: expected a redirect, got ${response.status}`);
  return response.headers.get("location");
}

test("the page that was asked for travels to the login page", async () => {
  assert.equal(await locationOf("/wallet"), "/login?next=%2Fwallet");
  assert.equal(await locationOf("/assessments/abc123?tab=report"), "/login?next=%2Fassessments%2Fabc123%3Ftab%3Dreport");
});

test("the dashboard needs no reminder: it is where a sign-in lands anyway", async () => {
  assert.equal(await locationOf("/dashboard"), "/login");
});

test("Next's own cache parameter is not part of the page that was asked for", async () => {
  assert.equal(await locationOf("/wallet?_rsc=abc123"), "/login?next=%2Fwallet");
});

test("a client cannot choose the page by sending the header itself", async () => {
  for (const forged of ["//evil.example/x", "https://evil.example/", "/admin", "/\\evil.example"]) {
    assert.equal(await locationOf("/wallet", { "x-hmw-path": forged }), "/login?next=%2Fwallet", forged);
  }
});

test("a hostile next value on the login page itself is ignored", async () => {
  const client = new Client();
  for (const next of ["//evil.example", "https://evil.example/", "/\\evil.example", "/api/health", "javascript:alert(1)"]) {
    const response = await client.fetch(`/login?next=${encodeURIComponent(next)}`);
    assert.equal(response.status, 200, next);
    // Next.js serialises the search parameters into its inline data scripts; that is data,
    // not markup. What matters is that no link, form field or attribute carries the value.
    const markup = (await response.text()).replace(/<script[\s\S]*?<\/script>/gi, "");
    assert.ok(!markup.includes("evil.example"), `the page markup repeats the hostile value: ${next}`);
    assert.ok(!/value="javascript:/i.test(markup) && !/href="javascript:/i.test(markup), `script address in the markup: ${next}`);
  }
});
