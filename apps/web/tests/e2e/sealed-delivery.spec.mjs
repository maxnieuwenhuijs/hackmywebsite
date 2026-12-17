// Sealed reports in a real browser (contract D20 to D23): who gets the wrapped key,
// what a passphrase typo costs, the recovery kit, replacing a key, and a report that
// was shaped by a hostile website. Another customer's link and an expired code are steps
// 10b and 10d of customer-journey.spec.mjs.

import { randomUUID } from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { signIn, trackPageErrors } from "../support/browser.mjs";
import { disconnect, prisma } from "../support/db.mjs";
import { TEST } from "../support/env.mjs";
import { createCustomer, createSealedReport, uniqueEmail } from "../support/factories.mjs";
import { appErrors, hydrated, nextButton, openReportDownloads, reportFrame, stepHeading, submitDeliveryForm } from "../support/journey.mjs";
import { waitForMail } from "../support/mail.mjs";
import { customerWithReport, deliveryMail, hostileReportHtml, kitFile, kitReportHtml } from "../support/sealed.mjs";
import { embeddedPdf } from "../../../../report-kit/pdf.mjs";

// jszip is the ZIP library the delivery page itself uses. Loaded the CommonJS way: the test runner cannot import it.
const JSZip = createRequire(import.meta.url)("jszip");

/** The files of a ZIP, without the entries of its folders, in order. */
const zipFiles = (archive) =>
  Object.values(archive.files)
    .filter((entry) => !entry.dir)
    .map((entry) => entry.name)
    .sort();

test.afterAll(async () => {
  await disconnect();
});

/** Every POST to the delivery API this page makes: one per unlock that reached the server. */
function watchUnlocks(page) {
  const unlocks = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && request.url().includes("/api/delivery/")) unlocks.push(request.url());
  });
  return unlocks;
}

async function fillDelivery(page, { code, passphrase }) {
  const open = page.getByRole("button", { name: "Open sealed report" });
  await hydrated(open);
  await page.getByLabel("48-hour delivery code").fill(code);
  await page.getByLabel("Report passphrase").fill(passphrase);
  return open;
}

test.describe("delivery page", () => {
  test("the signed-in owner opens the report with code and passphrase, and sees the hash of the sealed bundle", async ({ page, context }) => {
    const report = await customerWithReport({ prefix: "sealed-owner" });
    await signIn(context, report.user.email);
    const errors = trackPageErrors(page);
    const unlocks = watchUnlocks(page);
    await page.goto(`/delivery/${report.token}`);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Open your report.");
    await expect(page.getByText("You are signed in as the account owner", { exact: false })).toBeVisible();
    await expect(page.getByLabel("Recovery kit file"), "the owner needs no kit").toHaveCount(0);
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", /noindex/);
    await expect(page.locator('meta[name="referrer"]')).toHaveAttribute("content", "no-referrer");

    const answer = await submitDeliveryForm(page, { code: report.code, passphrase: report.passphrase });
    expect(answer.status).toBe(200);
    expect(answer.request.postDataJSON(), "only the code goes to the server").toEqual({ code: report.code });
    await expect(page.getByText(`Report decrypted for ${report.domain.hostname}`)).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText(/1 of 5 downloads used/)).toBeVisible();
    await expect(reportFrame(page).getByRole("heading", { level: 1 })).toContainText("Sealed test report");
    await expect(page.locator('iframe[title^="Sealed report for"]')).toHaveAttribute("sandbox", "allow-scripts allow-modals");
    expect(unlocks.length).toBe(1);
    // The opened report fills the window: the page under it is out of reach, and the bar holds the buttons.
    await expect(page.locator("[data-report-viewer]")).toBeVisible();
    expect(await page.evaluate(() => document.querySelector("main > a")?.closest("[inert]") !== null), "the page under the report cannot be reached").toBe(true);
    // The downloads sit behind one button, with the hash of the sealed bundle.
    await openReportDownloads(page);
    await expect(page.getByTestId("bundle-sha256")).toHaveText(report.bundle.sha256);
    // Next to the download buttons, one plain sentence: the file on the device is no longer protected (K26).
    await expect(page.getByTestId("download-note")).toHaveText(
      "A downloaded HTML, PDF or ZIP file is no longer protected once it is on your device: it is not encrypted, and the safeguards of this preview do not apply to it.",
    );
    await expect(page.getByText("A download is one fetch of the encrypted file with this code.", { exact: false })).toBeVisible();

    // This report was sealed without a PDF document, like every report from before there was one: no PDF button.
    await expect(page.getByRole("button", { name: "PDF", exact: true })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Print / PDF" })).toHaveCount(1);
    const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "HTML", exact: true }).click()]);
    expect(fs.readFileSync(await download.path(), "utf8"), "the download is the report exactly as it was sealed").toBe(report.plaintext);
    const [zip] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "ZIP", exact: true }).click()]);
    expect(zip.suggestedFilename()).toBe("hackmywebsite-report.zip");
    // The ZIP unpacks to folders and a page that explains them (src/lib/report-zip.ts). This report has no PDF
    // document, so there is no folder for one and the explanation does not name it.
    const archive = await JSZip.loadAsync(fs.readFileSync(await zip.path()));
    expect(zipFiles(archive)).toEqual(
      ["1 - View in your browser (best experience, interactive)/hackmywebsite-report.html", "START HERE - what is in this folder.html", "_data (this is your data, keep it safe)/manifest.json"].sort(),
    );
    expect(await archive.file("1 - View in your browser (best experience, interactive)/hackmywebsite-report.html").async("string")).toBe(report.plaintext);
    const explanation = await archive.file("START HERE - what is in this folder.html").async("string");
    expect(explanation).toContain("What is in this folder?");
    expect(explanation).toContain("Wat zit er in deze map?");
    expect(explanation).not.toContain("2 - Report (PDF)");
    const manifest = JSON.parse(await archive.file("_data (this is your data, keep it safe)/manifest.json").async("string"));
    expect(manifest).toMatchObject({ format: "hackmywebsite-sealed-report", version: 2, host: report.domain.hostname, sealedBundleSha256: report.bundle.sha256 });
    expect(manifest.files).toEqual({
      explanation: "START HERE - what is in this folder.html",
      report: "1 - View in your browser (best experience, interactive)/hackmywebsite-report.html",
      pdf: null,
    });
    expect(appErrors(errors)).toEqual([]);
  });

  test("a link in the report to one of its own sections scrolls inside the report, also on the still page", async ({ page, context }) => {
    // Every report of the kit has such links: the bar with its sections, and the link that skips its intro.
    const plaintext = `<!doctype html><title>Sections</title><h1>Sealed test report ${randomUUID()}</h1><a id="jump" href="#plan">Plan</a> <a id="leave" href="about:blank">Away</a><div style="height:3000px"></div><h2 id="plan">Plan section</h2><div style="height:3000px"></div>`;
    const report = await customerWithReport({ prefix: "sealed-sections", plaintext });
    await signIn(context, report.user.email);
    await page.goto(`/delivery/${report.token}`);
    const answer = await submitDeliveryForm(page, { code: report.code, passphrase: report.passphrase });
    expect(answer.status).toBe(200);
    const preview = page.locator('iframe[title^="Sealed report for"]');
    const frame = reportFrame(page);
    const jump = async (state) => {
      await expect(preview).toHaveAttribute("data-report-frame", state);
      await expect(frame.getByRole("heading", { level: 1 })).toContainText("Sealed test report");
      await expect(frame.locator("#plan")).not.toBeInViewport();
      await frame.locator("#jump").click();
      await expect(frame.locator("#plan"), `${state}: the section is scrolled to`).toBeInViewport();
      await expect(frame.getByRole("heading", { level: 1 }), `${state}: the frame still holds the report, not a page of the portal`).toContainText("Sealed test report");
      const inner = page.frames().find((candidate) => candidate !== page.mainFrame());
      expect(inner?.url(), `${state}: the frame did not load another address`).toMatch(/^about:srcdoc/);
      await expect(preview, `${state}: and the report did not start over`).toHaveAttribute("data-report-frame", state);
    };
    // Live: the script in front of the report keeps the link inside it.
    await jump("live");
    // The report leaves its frame and comes back as a still page. No script can help there: the link is written out.
    await frame.locator("#leave").click();
    await jump("still");
    await expect(preview).toHaveAttribute("sandbox", "");
    expect(new URL(page.url()).pathname).toBe(`/delivery/${report.token}`);
  });

  test("passphrase typos are caught in the browser: no request, no unlock used, then one unlock for the right one", async ({ page, context }) => {
    const report = await customerWithReport({ prefix: "sealed-typo" });
    await signIn(context, report.user.email);
    const unlocks = watchUnlocks(page);
    await page.goto(`/delivery/${report.token}`);

    for (const typo of ["not my passphrase at all", `${report.passphrase} `, report.passphrase.toUpperCase()]) {
      const open = await fillDelivery(page, { code: report.code, passphrase: typo });
      await open.click();
      await expect(page.getByText("Wrong passphrase. The report was not decrypted.")).toBeVisible({ timeout: 30_000 });
      await expect(page.locator("iframe")).toHaveCount(0);
      await page.getByLabel("Report passphrase").fill("");
    }
    expect(unlocks, "three typos, nothing sent").toEqual([]);
    expect((await prisma.deliveryCode.findUnique({ where: { id: report.delivery.id } })).downloads).toBe(0);

    const answer = await submitDeliveryForm(page, { code: report.code, passphrase: report.passphrase });
    expect(answer.status).toBe(200);
    await expect(page.getByText(/1 of 5 downloads used/)).toBeVisible({ timeout: 30_000 });
    expect(unlocks.length).toBe(1);
  });

  test("a visitor who is not signed in gets no key from the server and opens the report with the recovery kit", async ({ page }) => {
    const report = await customerWithReport({ prefix: "sealed-kit" });
    const other = await createCustomer({ email: uniqueEmail("sealed-otherkit"), reportKeyPassphrase: `other ${randomUUID()}` });
    const errors = trackPageErrors(page);
    const unlocks = watchUnlocks(page);
    await page.goto(`/delivery/${report.token}`);
    await expect(page.getByLabel("Recovery kit file")).toBeVisible();
    await expect(page.getByRole("link", { name: "Sign in as the account owner" })).toHaveAttribute("href", "/login");
    expect(await page.content(), "the wrapped key is not in the page").not.toContain(JSON.parse(report.key.encryptedPrivateKey).ciphertext.slice(0, 40));

    // Without a kit the code is not even sent.
    const open = await fillDelivery(page, { code: report.code, passphrase: report.passphrase });
    await open.click();
    await expect(page.getByText("Load your recovery kit file first", { exact: false })).toBeVisible();
    expect(unlocks).toEqual([]);

    // A file that is not a kit, and the kit of another key, are refused before anything is sent.
    await page.getByLabel("Recovery kit file").setInputFiles({ name: "notes.json", mimeType: "application/json", buffer: Buffer.from('{"hello":"world"}') });
    await expect(page.getByText("This file is not a hackmywebsite.ai recovery kit.")).toBeVisible();
    await page.getByLabel("Recovery kit file").setInputFiles(kitFile(other.key));
    await expect(page.getByText(`This recovery kit is for key ${other.key.keyId}.`, { exact: false })).toBeVisible();
    await open.click();
    await expect(page.getByText("Load your recovery kit file first", { exact: false })).toBeVisible();
    expect(unlocks).toEqual([]);

    // The right kit: read in the browser, never uploaded.
    const uploads = [];
    page.on("request", (request) => {
      const body = request.postData() || "";
      if (body.includes("encryptedPrivateKey") || body.includes("hackmywebsite-ai-report-key")) uploads.push(request.url());
    });
    await page.getByLabel("Recovery kit file").setInputFiles(kitFile(report.key));
    await expect(page.getByText(`Recovery kit for key ${report.key.keyId} loaded. It stays in this browser.`)).toBeVisible();
    const answer = await submitDeliveryForm(page, { code: report.code, passphrase: report.passphrase });
    expect(answer.status).toBe(200);
    expect(answer.body.key, "link plus code never returns the wrapped key to a visitor").toBeNull();
    await expect(page.getByText(`Report decrypted for ${report.domain.hostname}`)).toBeVisible({ timeout: 30_000 });
    await expect(reportFrame(page).getByRole("heading", { level: 1 })).toContainText("Sealed test report");
    expect(uploads, "the kit never left the browser").toEqual([]);
    expect(unlocks.length).toBe(1);
    expect(appErrors(errors)).toEqual([]);
  });
});

test.describe("a report shaped by a hostile website", () => {
  const beacon = "http://hostile-beacon.e2e.invalid";

  test("nothing in it runs, loads, submits or leaves the frame: not in the preview and not when printing", async ({ page, context }) => {
    const marker = `HOSTILE-${randomUUID()}`;
    const customer = await createCustomer({ email: uniqueEmail("sealed-hostile"), verifiedDomain: true, reportKeyPassphrase: `hostile ${randomUUID()}` });
    const report = await createSealedReport({ user: customer.user, domain: customer.domain, key: customer.key, plaintext: hostileReportHtml({ marker, beacon }) });
    await signIn(context, customer.user.email);

    // Two views of the same thing. A route handler only sees a request that really is on
    // its way to the network. The "request" event also fires for a load the browser
    // refuses itself, and then says why.
    const reachedTheNetwork = [];
    await context.route(`${beacon}/**`, (route) => {
      reachedTheNetwork.push(route.request().url());
      return route.abort();
    });
    const refusedByTheBrowser = [];
    context.on("requestfailed", (request) => {
      if (request.url().startsWith(beacon)) refusedByTheBrowser.push(`${new URL(request.url()).pathname} ${request.failure()?.errorText}`);
    });
    const popups = [];
    context.on("page", (popup) => popups.push(popup.url()));
    await page.addInitScript(() => {
      const original = window.open;
      window.open = (...args) => {
        window.__windowOpened = true;
        return original.apply(window, args);
      };
    });

    await page.goto(`/delivery/${report.token}`);
    const title = await page.title();
    const answer = await submitDeliveryForm(page, { code: report.code, passphrase: customer.passphrase });
    expect(answer.status).toBe(200);
    const frame = reportFrame(page);
    await expect(frame.locator("#marker"), "the report itself is shown").toHaveText(marker);

    // The preview runs scripts, in an origin of its own, and our content policy in front of the report lets only the
    // report kit's run, by hash. The script and the event handlers of this report are not among them.
    const preview = page.locator('iframe[title^="Sealed report for"]');
    await expect(preview).toHaveAttribute("sandbox", "allow-scripts allow-modals");
    expect(await preview.getAttribute("srcdoc")).toMatch(/^<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'sha256-/);
    // A click on the form and on the link inside the report goes nowhere.
    await frame.locator("#send").click({ timeout: 5_000 }).catch(() => undefined);
    await frame.locator("#out").click({ timeout: 5_000 }).catch(() => undefined);
    // The report asks for a refresh after two seconds, to the beacon. The browser refuses that address, and the page
    // sees the frame leave the report: it shows the report again as a still page, without any script.
    await page.waitForTimeout(3_500);
    await expect(preview).toHaveAttribute("data-report-frame", "still");
    await expect(preview).toHaveAttribute("sandbox", "");
    await expect(frame.locator("#marker"), "the report is back").toHaveText(marker);
    expect(new URL(page.url()).pathname).toBe(`/delivery/${report.token}`);

    // Print of a still report: a second frame that may open the print dialog and nothing else. No new window.
    await page.getByRole("button", { name: "Print / PDF" }).click();
    const printFrame = page.locator("iframe[data-report-print]");
    await expect(printFrame).toHaveCount(1);
    await expect(printFrame).toHaveAttribute("sandbox", "allow-same-origin allow-modals");
    expect(await printFrame.getAttribute("srcdoc")).toMatch(/^<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'/);
    // The print copy really loaded (the page's own security headers do not block it), and it is the report.
    await expect
      .poll(() => page.evaluate(() => document.querySelector("iframe[data-report-print]")?.contentDocument?.getElementById("marker")?.textContent ?? null))
      .toBe(marker);
    await page.waitForTimeout(2_500);

    expect(await page.evaluate(() => window.__pwned), "no script or event handler of the report ran").toBeUndefined();
    expect(await page.evaluate(() => Boolean(window.__windowOpened)), "the report is never written into a new window").toBe(false);
    expect(await page.title()).toBe(title);
    expect(popups).toEqual([]);
    expect(reachedTheNetwork, "no request left the browser for anything in the report").toEqual([]);
    for (const refusal of refusedByTheBrowser) {
      expect(refusal, "whatever the report tried to load was stopped by the content policy").toMatch(/csp/i);
    }
  });
});

test.describe("a report made by the worker", () => {
  test("works in the preview as the downloaded file does: risk map, filters, open all, print and full screen", async ({ page, context }) => {
    const report = await customerWithReport({ prefix: "sealed-kit", plaintext: kitReportHtml() });
    await signIn(context, report.user.email);
    const errors = trackPageErrors(page);
    await page.goto(`/delivery/${report.token}`);
    const answer = await submitDeliveryForm(page, { code: report.code, passphrase: report.passphrase });
    expect(answer.status).toBe(200);
    const preview = page.locator('iframe[title^="Sealed report for"]');
    await expect(preview).toHaveAttribute("sandbox", "allow-scripts allow-modals");
    const frame = reportFrame(page);

    // The risk map is drawn by the report's own script: five by five cells, a marker per finding.
    await expect(frame.locator(".matrix__cell")).toHaveCount(25, { timeout: 15_000 });
    await expect(frame.locator(".matrix .marker")).toHaveCount(5);

    // "Ernstig" keeps the critical and the high finding, "Alle" brings the rest back.
    const findings = frame.locator("details[data-finding]");
    await expect(findings).toHaveCount(5);
    await frame.locator('[data-filter="ernstig"]').click();
    await expect(frame.locator('[data-filter="ernstig"]')).toHaveAttribute("aria-pressed", "true");
    await expect(frame.locator("details[data-finding]:not(.is-filtered-out)")).toHaveCount(2);
    await frame.locator('[data-filter="alle"]').click();
    await expect(frame.locator("details[data-finding].is-filtered-out")).toHaveCount(0);

    // A menu link and a "read" button move inside the report: the frame stays on it, and stays live.
    const inner = await (await preview.elementHandle()).contentFrame();
    await frame.locator('.topnav a[href="#kaart"]').click();
    await expect.poll(() => inner.evaluate(() => scrollY), "the menu link scrolled the report").toBeGreaterThan(200);
    await frame.locator("[data-open]").first().click();
    await expect(frame.locator("details[data-finding][open]")).toHaveCount(1);
    await expect(preview).toHaveAttribute("data-report-frame", "live");
    expect(inner.url()).toBe("about:srcdoc");

    // Open all, and close all again.
    const openAll = frame.locator("[data-expand-all]");
    await openAll.click();
    await expect(frame.locator("details[data-finding]:not([open])")).toHaveCount(0);
    await openAll.click();
    await expect(frame.locator("details[data-finding][open]")).toHaveCount(0);

    // This report has no PDF document inside. Print / PDF on the page: the report prints itself, every finding open.
    // The report's own button asks the page, and so prints the same way.
    await inner.evaluate(() => {
      window.print = () => document.documentElement.setAttribute("data-printed", String(document.querySelectorAll("details[data-finding]:not([open])").length));
    });
    await page.getByRole("button", { name: "Print / PDF" }).click();
    await expect(frame.locator("html"), "printed, with every finding open").toHaveAttribute("data-printed", "0");
    await inner.evaluate(() => document.documentElement.removeAttribute("data-printed"));
    await frame.locator("[data-print]").first().click();
    await expect(frame.locator("html"), "with every finding open, too").toHaveAttribute("data-printed", "0");
    await expect(page.locator("iframe[data-report-print]")).toHaveCount(0);

    // Full screen: the report fills the screen.
    await page.getByRole("button", { name: "Full screen" }).click();
    await expect.poll(() => page.evaluate(() => document.fullscreenElement?.getAttribute("title") ?? null)).toMatch(/^Sealed report for/);
    await page.evaluate(() => document.exitFullscreen());

    await expect(preview, "nothing made it leave its page").toHaveAttribute("data-report-frame", "live");
    // The report links its web fonts. The preview loads nothing from outside, so it refuses them: that is all.
    const fonts = (line) => line.includes("the stylesheet 'https://fonts.googleapis.com/");
    expect(appErrors(errors).filter((line) => !fonts(line))).toEqual([]);
  });
});

test.describe("a report with its PDF document", () => {
  test("hands out the document: from the bar, from the report's own button, from the menu and in the ZIP", async ({ page, context }) => {
    const plaintext = kitReportHtml({ pdf: true });
    const pdfFile = Buffer.from(embeddedPdf(plaintext).bytes);
    const report = await customerWithReport({ prefix: "sealed-pdf", plaintext });
    await signIn(context, report.user.email);
    const errors = trackPageErrors(page);
    await page.goto(`/delivery/${report.token}`);
    const answer = await submitDeliveryForm(page, { code: report.code, passphrase: report.passphrase });
    expect(answer.status).toBe(200);
    const preview = page.locator('iframe[title^="Sealed report for"]');
    const frame = reportFrame(page);
    await expect(frame.locator(".matrix__cell"), "the report works as ever").toHaveCount(25, { timeout: 15_000 });

    // The preview shows the report without the document: the frame has no use for it.
    expect(await preview.getAttribute("srcdoc")).not.toContain('<script type="application/pdf"');
    const inner = await (await preview.elementHandle()).contentFrame();
    expect(await inner.evaluate(() => document.querySelectorAll('script[type="application/pdf"]').length)).toBe(0);
    await inner.evaluate(() => {
      window.print = () => document.documentElement.setAttribute("data-printed", "1");
    });

    // The bar: one button, and it gives the document itself, named after the site.
    const name = `hackmywebsite-${report.domain.hostname}.pdf`;
    await expect(page.getByRole("button", { name: "Print / PDF" })).toHaveCount(0);
    const [fromBar] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Download PDF" }).click()]);
    expect(fromBar.suggestedFilename()).toBe(name);
    const saved = fs.readFileSync(await fromBar.path());
    expect(saved.subarray(0, 8).toString("latin1")).toBe("%PDF-1.7");
    expect(saved.equals(pdfFile), "the document the typesetter made, byte for byte").toBe(true);

    // The report's own "save as PDF" button sits in a frame that may not hand out a file: the page does it.
    const [fromReport] = await Promise.all([page.waitForEvent("download"), frame.locator("[data-print]").first().click()]);
    expect(fromReport.suggestedFilename()).toBe(name);
    expect(fs.readFileSync(await fromReport.path()).equals(pdfFile)).toBe(true);
    // Nothing printed: no dialog in the frame, no print frame on the page.
    expect(await inner.evaluate(() => document.documentElement.hasAttribute("data-printed"))).toBe(false);
    await expect(page.locator("iframe[data-report-print]")).toHaveCount(0);
    await expect(preview, "and the report stayed on its page").toHaveAttribute("data-report-frame", "live");

    // Behind Download: HTML, PDF and ZIP. The HTML is the report as it was sealed, document and all.
    await openReportDownloads(page);
    const [fromMenu] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "PDF", exact: true }).click()]);
    expect(fs.readFileSync(await fromMenu.path()).equals(pdfFile)).toBe(true);
    const [html] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "HTML", exact: true }).click()]);
    expect(fs.readFileSync(await html.path(), "utf8")).toBe(plaintext);
    const [zip] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "ZIP", exact: true }).click()]);
    const archive = await JSZip.loadAsync(fs.readFileSync(await zip.path()));
    // A folder for the browser, a folder for the PDF, a folder for the data, and the page that explains them.
    const pdfPath = `2 - Report (PDF)/${name}`;
    expect(zipFiles(archive)).toEqual(
      ["1 - View in your browser (best experience, interactive)/hackmywebsite-report.html", pdfPath, "START HERE - what is in this folder.html", "_data (this is your data, keep it safe)/manifest.json"].sort(),
    );
    expect(Buffer.from(await archive.file(pdfPath).async("uint8array")).equals(pdfFile)).toBe(true);
    expect(await archive.file("1 - View in your browser (best experience, interactive)/hackmywebsite-report.html").async("string")).toBe(plaintext);
    expect(await archive.file("START HERE - what is in this folder.html").async("string")).toContain("2 - Report (PDF)");
    expect(JSON.parse(await archive.file("_data (this is your data, keep it safe)/manifest.json").async("string")).files.pdf).toBe(pdfPath);

    const fonts = (line) => line.includes("the stylesheet 'https://fonts.googleapis.com/");
    expect(appErrors(errors).filter((line) => !fonts(line))).toEqual([]);
  });
});

test.describe("the report of the demo account", () => {
  // A page by itself (/demo/report), under the same guard as a customer's report and in a sandbox of its own,
  // but without a page around it that can hand out a file. Its own PDF button must still do something: it prints.
  const file = path.join(TEST.reportStorageDir, "demo", "report.html");
  let kept = null;
  test.beforeAll(() => {
    kept = fs.existsSync(file) ? fs.readFileSync(file) : null;
    fs.mkdirSync(path.dirname(file), { recursive: true });
  });
  test.afterAll(() => {
    if (kept) fs.writeFileSync(file, kept);
    else fs.rmSync(file, { force: true });
  });

  for (const [what, pdf] of [["a report without a PDF document", false], ["a report with one, which this page may not hand out", true]]) {
    test(`its own PDF button prints: ${what}`, async ({ page, context }) => {
      fs.writeFileSync(file, kitReportHtml({ pdf }));
      await signIn(context, "demo@hackmywebsite.ai");
      let downloads = 0;
      page.on("download", () => {
        downloads += 1;
      });
      const response = await page.goto("/demo/report");
      expect(response.headers()["content-security-policy"]).toContain("sandbox allow-scripts allow-modals");
      await expect(page.locator(".matrix__cell"), "the report's own scripts run").toHaveCount(25, { timeout: 15_000 });
      expect(await page.locator('script[type="application/pdf"]').count()).toBe(pdf ? 1 : 0);
      await page.evaluate(() => {
        window.print = () => document.documentElement.setAttribute("data-printed", String(document.querySelectorAll("details[data-finding]:not([open])").length));
      });
      await page.locator("[data-print]").first().click();
      await expect(page.locator("html"), "printed").toHaveAttribute("data-printed", /\d/);
      expect(downloads, "no file left the page").toBe(0);
    });
  }
});

test.describe("report key page", () => {
  test("a weak passphrase is refused with a reason before any key is made", async ({ page, context }) => {
    const email = uniqueEmail("sealed-weak");
    await signIn(context, email);
    const posts = [];
    page.on("request", (request) => {
      if (request.method() === "POST" && request.url().endsWith("/api/report-key")) posts.push(request.url());
    });
    await page.goto("/report-key");
    await expect(stepHeading(page)).toHaveText("Create your report passphrase");
    await hydrated(nextButton(page));
    const attempt = async (passphrase) => {
      await page.getByLabel("Passphrase", { exact: true }).fill(passphrase);
      await nextButton(page).click();
    };

    await attempt("password12345");
    await expect(page.locator('p[role="alert"]')).toHaveText("Too easy to guess. Use a few unrelated words instead of a common word with numbers.");
    await attempt("aaaaaaaaaaaaaaaa");
    await expect(page.locator('p[role="alert"]')).toHaveText("Too repetitive. Use several different words.");
    await expect(stepHeading(page), "a weak one leads nowhere").toHaveText("Create your report passphrase");
    await page.getByLabel("Passphrase", { exact: true }).fill("four unrelated words here");
    await expect(page.getByText("Strong", { exact: true })).toBeVisible();
    await nextButton(page).click();
    await expect(stepHeading(page)).toHaveText("Repeat passphrase");
    await page.getByLabel("Repeat passphrase").fill("four unrelated words there");
    await page.getByRole("button", { name: "Create report key" }).click();
    await expect(page.locator('p[role="alert"]')).toHaveText("The two passphrases do not match.");
    expect(posts, "nothing was sent for a refused passphrase").toEqual([]);
    const user = await prisma.user.findUnique({ where: { email } });
    expect(await prisma.userKey.count({ where: { userId: user.id } })).toBe(0);
  });

  test("the recovery kit from the page opens a report on a device that is not signed in", async ({ page, context, browser }) => {
    const report = await customerWithReport({ prefix: "sealed-kitpage" });
    await signIn(context, report.user.email);
    await page.goto("/report-key");
    await expect(page.getByRole("heading", { name: "Report key is ready" })).toBeVisible();
    await expect(page.getByText(`key id ${report.key.keyId}`)).toBeVisible();
    await expect(page.getByText("1 report sealed to it", { exact: false })).toBeVisible();
    const kitButton = page.getByRole("button", { name: "Download recovery kit" });
    await hydrated(kitButton);
    const [download] = await Promise.all([page.waitForEvent("download"), kitButton.click()]);
    expect(download.suggestedFilename()).toBe(`hackmywebsite-report-key-${report.key.keyId}.json`);
    const kitPath = await download.path();
    const kit = JSON.parse(fs.readFileSync(kitPath, "utf8"));
    expect(kit).toMatchObject({ format: "hackmywebsite-ai-report-key", version: 1, keyId: report.key.keyId, kdf: { name: "PBKDF2", hash: "SHA-256", iterations: 600_000 } });
    expect(JSON.stringify(kit), "the kit does not contain the passphrase").not.toContain(report.passphrase);

    const elsewhere = await browser.newContext();
    const device = await elsewhere.newPage();
    await device.goto(`${TEST.appUrl}/delivery/${report.token}`);
    await device.getByLabel("Recovery kit file").setInputFiles(kitPath);
    await expect(device.getByText(`Recovery kit for key ${report.key.keyId} loaded.`, { exact: false })).toBeVisible();
    const answer = await submitDeliveryForm(device, { code: report.code, passphrase: report.passphrase });
    expect(answer.status).toBe(200);
    await expect(device.getByText(`Report decrypted for ${report.domain.hostname}`)).toBeVisible({ timeout: 30_000 });
    await elsewhere.close();
  });

  test("the passphrase check and the kit check run in the browser and tell the truth", async ({ page, context }) => {
    const report = await customerWithReport({ prefix: "sealed-check" });
    const stranger = await createCustomer({ email: uniqueEmail("sealed-strangerkit"), reportKeyPassphrase: `stranger ${randomUUID()}` });
    await signIn(context, report.user.email);
    const requests = [];
    page.on("request", (request) => {
      // Anything the app itself would send. The dev server's own tooling requests do not count.
      const { pathname } = new URL(request.url());
      if (request.method() !== "GET" && !pathname.startsWith("/_next") && !pathname.startsWith("/__nextjs")) requests.push(`${request.method()} ${pathname}`);
    });
    await page.goto("/report-key");
    await page.getByText("Check your passphrase or a recovery kit").click();
    const check = page.getByRole("button", { name: "Check passphrase" });
    await hydrated(check);

    await page.getByLabel("Passphrase to check").fill("definitely not it");
    await check.click();
    await expect(page.locator('p[role="status"]')).toHaveText(`That is not the passphrase for key ${report.key.keyId}.`, { timeout: 30_000 });
    await page.getByLabel("Passphrase to check").fill(report.passphrase);
    await check.click();
    await expect(page.locator('p[role="status"]')).toHaveText(`Correct. This passphrase opens key ${report.key.keyId}.`, { timeout: 30_000 });

    await page.getByLabel("Recovery kit to check (optional)").setInputFiles(kitFile(report.key));
    await expect(page.getByText(`This kit belongs to your current key (${report.key.keyId}).`)).toBeVisible();
    await page.getByLabel("Recovery kit to check (optional)").setInputFiles(kitFile(stranger.key));
    await expect(page.getByText(`This kit is for key ${stranger.key.keyId}, which is not a key of this account.`)).toBeVisible();
    expect(requests, "checking sends nothing").toEqual([]);
  });

  test("replacing the key: the new key takes over, the old one is listed, and the old report opens with the old passphrase", async ({ page, context }) => {
    test.setTimeout(180_000);
    const report = await customerWithReport({ prefix: "sealed-replace" });
    const newPassphrase = `replacement passphrase ${randomUUID()}`;
    await signIn(context, report.user.email);
    const errors = trackPageErrors(page);
    await page.goto("/report-key");
    await page.getByRole("link", { name: "Lost the passphrase? Replace the report key" }).click();

    // Step 1: what it means for the reports of the key there is. The box is the customer's to tick.
    await expect(stepHeading(page)).toHaveText("Replace report key");
    await hydrated(nextButton(page));
    await expect(page.getByText(`The current key (${report.key.keyId}) is`, { exact: false })).toBeVisible();
    await nextButton(page).click();
    expect(await page.getByRole("checkbox").evaluate((element) => element.validity.valueMissing), "the box is required").toBe(true);
    await expect(stepHeading(page)).toHaveText("Replace report key");
    await page.getByRole("checkbox").check();
    await nextButton(page).click();

    // Steps 2 and 3: the new passphrase, twice.
    await expect(stepHeading(page)).toHaveText("New passphrase");
    await page.getByLabel("New passphrase", { exact: true }).fill(newPassphrase);
    await nextButton(page).click();
    await expect(stepHeading(page)).toHaveText("Repeat new passphrase");
    await page.getByLabel("Repeat new passphrase").fill(newPassphrase);
    const saving = page.waitForRequest((request) => request.url().endsWith("/api/report-key") && request.method() === "POST");
    await page.getByRole("button", { name: "Replace report key" }).click();
    const saved = await saving;
    expect(saved.postDataJSON().replace).toBe(true);
    expect(saved.postData(), "neither passphrase leaves the browser").not.toContain(newPassphrase);

    // Step 4: the recovery kit of the new key.
    await expect(stepHeading(page)).toHaveText("Save your recovery kit", { timeout: 90_000 });
    const active = await prisma.userKey.findFirst({ where: { userId: report.user.id, revokedAt: null } });
    expect(active.keyId).not.toBe(report.key.keyId);
    expect(active.rotatedFrom).toBe(report.key.keyId);
    const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Download recovery kit" }).click()]);
    expect(download.suggestedFilename()).toBe(`hackmywebsite-report-key-${active.keyId}.json`);
    await expect(stepHeading(page)).toHaveText("Report key is ready");
    await expect(page.getByText(`key id ${active.keyId}`)).toBeVisible();
    await expect(page.getByRole("heading", { name: "Earlier keys" })).toBeVisible();
    const earlier = page.getByRole("listitem").filter({ hasText: report.key.keyId });
    await expect(earlier).toContainText("1 report sealed to it");
    await expect(earlier.getByRole("button", { name: `Kit for ${report.key.keyId}` })).toBeVisible();

    // The report from before the change: still sealed to the old key, still opened by the old passphrase.
    await page.goto(`/delivery/${report.token}`);
    await expect(page.getByText(`(${report.key.keyId}, an earlier key: use the passphrase you had for it)`, { exact: false })).toBeVisible();
    const open = await fillDelivery(page, { code: report.code, passphrase: newPassphrase });
    await open.click();
    await expect(page.getByText("Wrong passphrase. The report was not decrypted.")).toBeVisible({ timeout: 30_000 });
    const answer = await submitDeliveryForm(page, { code: report.code, passphrase: report.passphrase });
    expect(answer.status).toBe(200);
    await expect(page.getByText(`Report decrypted for ${report.domain.hostname}`)).toBeVisible({ timeout: 30_000 });
    expect(appErrors(errors)).toEqual([]);
  });
});

test.describe("run page", () => {
  test("the final report card shows the state of the delivery code, the bundle hash and an honest reissue", async ({ page, context }) => {
    const report = await customerWithReport({ prefix: "sealed-card" });
    await signIn(context, report.user.email);
    await page.goto(`/assessments/${report.run.id}`);
    const runPage = `/assessments/${report.run.id}`;
    const card = page.locator("[data-final-report-card]");
    await expect(card, "the run page renders the card").toHaveCount(1);

    // The fixture's code has a random link token, like codes from before the change:
    // the card says the code is active but cannot rebuild its link.
    await expect(card).toHaveAttribute("data-final-report-card", "active");
    await expect(card.getByText("Code active", { exact: true })).toBeVisible();
    await expect(card.getByText("5 of 5 downloads left", { exact: false })).toBeVisible();
    await expect(card.getByText("Open it with the link in the email", { exact: false })).toBeVisible();
    await expect(card.getByTestId("bundle-sha256")).toHaveText(report.bundle.sha256);
    // How it is sealed is behind a toggle.
    await card.locator("details > summary").last().click();
    await expect(card.getByText(report.key.keyId)).toBeVisible();

    // A new code: mailed, and the card offers the same link the mail carries, derived, not stored.
    const since = Date.now();
    await card.getByRole("button", { name: "Email me a new code" }).click();
    await expect(page).toHaveURL(/reissued=1/);
    await expect(page.getByText("A new delivery code was created. The old code no longer works.")).toBeVisible();
    const fresh = deliveryMail(await waitForMail({ to: report.user.email, subject: "New delivery code", since }));
    const open = card.getByRole("link", { name: "Open sealed report" });
    await expect(open).toHaveAttribute("href", new URL(fresh.link).pathname);
    await expect(card.locator("[data-mail-status]")).toHaveAttribute("data-mail-status", "sent");
    await expect(card.getByText("The code was mailed to", { exact: false })).toBeVisible();

    // The link from the card opens the delivery page for the owner, and the card counts the unlock.
    await open.click();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Open your report.");
    const answer = await submitDeliveryForm(page, { code: fresh.code, passphrase: report.passphrase });
    expect(answer.status).toBe(200);
    await expect(page.getByText(`Report decrypted for ${report.domain.hostname}`)).toBeVisible({ timeout: 30_000 });
    await openReportDownloads(page);
    await expect(page.getByTestId("bundle-sha256"), "the delivery page shows the same hash as the card").toHaveText(report.bundle.sha256);
    await page.goto(runPage);
    await expect(card.getByText("4 of 5 downloads left", { exact: false })).toBeVisible();

    // Expired, used up and locked codes are named for what they are, and never offer a link.
    const latest = await prisma.deliveryCode.findFirst({ where: { bundleId: report.bundle.id }, orderBy: { createdAt: "desc" } });
    await prisma.deliveryCode.update({ where: { id: latest.id }, data: { expiresAt: new Date(Date.now() - 60_000) } });
    await page.reload();
    await expect(card).toHaveAttribute("data-final-report-card", "expired");
    await expect(card.getByText("Code expired", { exact: true })).toBeVisible();
    await expect(card.getByRole("link", { name: "Open sealed report" })).toHaveCount(0);
    await expect(card.getByRole("button", { name: "Email me a new code" })).toBeVisible();

    await prisma.deliveryCode.update({ where: { id: latest.id }, data: { expiresAt: new Date(Date.now() + 3600_000), downloads: 5 } });
    await page.reload();
    await expect(card).toHaveAttribute("data-final-report-card", "used");
    await expect(card.getByText("Code used up", { exact: true })).toBeVisible();

    await prisma.deliveryCode.update({ where: { id: latest.id }, data: { downloads: 0, attempts: 10, lockedAt: new Date() } });
    await page.reload();
    await expect(card).toHaveAttribute("data-final-report-card", "locked");
    await expect(card.getByText("after 10 wrong attempts", { exact: false })).toBeVisible();

    // Six new codes in an hour is the limit: the button gives way to the reason and the time.
    for (let request = 2; request <= 6; request++) {
      await page.goto(runPage);
      await card.getByRole("button", { name: "Email me a new code" }).click();
      await expect(page).toHaveURL(/reissued=1/);
    }
    await page.goto(runPage);
    await expect(card.locator('[data-reissue="limited"]')).toContainText("You requested 6 new codes in the last hour.");
    await expect(card.getByRole("button", { name: "Email me a new code" })).toHaveCount(0);
    await expect(card).toHaveAttribute("data-final-report-card", "active");
    expect(await prisma.deliveryCode.count({ where: { bundleId: report.bundle.id, lockedAt: null } }), "one working code").toBe(1);
  });

  test("a finished run without a sealed report says so and offers no code", async ({ page, context }) => {
    const customer = await createCustomer({ email: uniqueEmail("sealed-nobundle"), verifiedDomain: true });
    const failed = await prisma.run.create({
      data: {
        userId: customer.user.id,
        domainId: customer.domain.id,
        url: `https://${customer.domain.hostname}/`,
        host: customer.domain.hostname,
        tier: "RECON",
        mode: "RECON",
        engine: "SWARM",
        status: "FAILED",
        customerBudgetCents: 5000,
        internalCapCents: 400,
        finishedAt: new Date(),
      },
    });
    await signIn(context, customer.user.email);
    await page.goto(`/assessments/${failed.id}`);
    const card = page.locator("[data-final-report-card]");
    await expect(card).toHaveAttribute("data-final-report-card", "no-report");
    await expect(card.getByText("This run ended without a report.")).toBeVisible();
    await expect(card.getByRole("button", { name: "Email me a new code" })).toHaveCount(0);
    await expect(card.getByRole("link", { name: "Open sealed report" })).toHaveCount(0);
  });

  test("a customer cannot request a code for somebody else's report by changing the form", async ({ page, context }) => {
    const victim = await customerWithReport({ prefix: "sealed-victim" });
    const attacker = await customerWithReport({ prefix: "sealed-attacker" });
    await signIn(context, attacker.user.email);
    await page.goto(`/assessments/${attacker.run.id}`);
    const card = page.locator("[data-final-report-card]");
    const button = card.getByRole("button", { name: "Email me a new code" });
    await expect(button).toBeVisible();
    await card.locator('input[name="runId"]').evaluate((input, runId) => {
      input.value = runId;
    }, victim.run.id);
    const since = Date.now();
    await button.click();
    // The forged run id really was sent: the answer is about the victim's run, and it is a refusal.
    await page.waitForURL(new RegExp(`/assessments/${victim.run.id}`));
    expect(new URL(page.url()).searchParams.get("error")).toBe("report");
    expect(await prisma.deliveryCode.count({ where: { bundleId: victim.bundle.id } }), "the victim's code is untouched").toBe(1);
    expect((await prisma.deliveryCode.findUnique({ where: { id: victim.delivery.id } })).lockedAt).toBeNull();
    expect(await prisma.deliveryCode.count({ where: { bundleId: attacker.bundle.id } }), "and nothing was issued for the attacker's own run either").toBe(1);
    const mails = await prisma.emailOutbox.count({ where: { userId: victim.user.id, kind: "report_ready", createdAt: { gte: new Date(since) } } });
    expect(mails).toBe(0);
  });
});
