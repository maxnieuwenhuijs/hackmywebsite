// Offline tests of the scroll intro that opens every report (report-kit/story.mjs).
//
// The intro may only repeat what the report under it says, and its rules decide which scenes and
// which pictures a report gets. Both are tested here, on the example report of the kit and on
// made-up facts. report-scripts.test.mjs tests that a built report really carries its intro.
//   node --test worker/report-story.test.mjs
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { LANGS } from "../i18n.mjs";
import { RULES, SEVERITIES, STORY_END, STORY_LANGS, STORY_START, StoryError, factsFromHtml, hasStory, planStory, renderStory, stripStory, withStory } from "../report-kit/story.mjs";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");
const KIT = path.join(REPO_ROOT, "report-kit");
const example = fs.readFileSync(path.join(KIT, "voorbeeld.html"), "utf8");
/** The example report without its intro: what a writer hands to the bundler. */
const bare = stripStory(example);

// ------------------------------------------------------------------ the rules

const many = (sev, n) => Array.from({ length: n }, () => sev);

/** Facts as factsFromHtml gives them, for a made-up report with these severities. */
function facts({ sevs = [], statuses = [], host = "example.com", good = 0, tasks = [0, 0, 0], chain = 0 } = {}) {
  const findings = sevs.map((sev, i) => ({ n: i + 1, sev, status: statuses[i] || "bevestigd", title: `Punt ${i + 1}`, where: "/x", sevLabel: sev, statusLabel: "Bevestigd" }));
  const counts = Object.fromEntries(SEVERITIES.map((sev) => [sev, findings.filter((finding) => finding.sev === sev).length]));
  const urgent = counts.kritiek + counts.hoog;
  return {
    lang: "nl",
    host,
    eyebrow: "Beveiligingsrapport · 1 januari 2027",
    mode: "Actief, van buitenaf",
    brand: { mark: "", name: "" },
    verdict: { title: "Het oordeel", lede: "De uitleg." },
    findings,
    counts,
    sevLabels: Object.fromEntries(SEVERITIES.map((sev) => [sev, sev])),
    findingsLabel: "Bevindingen",
    today: urgent ? { label: "Vandaag oplossen", value: urgent } : null,
    good: good ? { value: good, note: "soorten aanvallen lukten niet", items: Array.from({ length: good }, (_, i) => `Goed ${i + 1}`) } : null,
    plan: { label: "Stappenplan", phases: ["Vandaag", "Deze week", "Deze maand"].map((title, i) => ({ title, tasks: Array.from({ length: tasks[i] }, (_, j) => `Klus ${i + 1}.${j + 1}`) })) },
    chain: chain ? { eyebrow: "Aanvalsketen", title: "Zo ging het", steps: Array.from({ length: chain }, (_, i) => ({ label: `Stap ${i + 1}`, title: `Handeling ${i + 1}` })) } : null,
    incomplete: "",
  };
}
const scenesOf = (plan) => plan.scenes.map((scene) => `${scene.id}:${scene.variant}`);
const sceneOf = (plan, id) => plan.scenes.find((scene) => scene.id === id)?.variant;

test("the rules pick the scenes from what the report holds", () => {
  // nothing found: no cards, no plan, a calm picture
  const clean = planStory(facts());
  assert.deepEqual([clean.tone, clean.level], ["schoon", 1]);
  assert.deepEqual(scenesOf(clean), ["intro:line", "count:zero", "verdict:clean", "outro:rise"]);

  // everything a report can hold
  const full = planStory(facts({ sevs: ["kritiek", ...many("hoog", 4), ...many("laag", 8)], good: 4, tasks: [2, 3, 1], chain: 5 }));
  assert.deepEqual(scenesOf(full), ["intro:line", "count:tiles-sm", "verdict:alarm", "chain:steps", "spotlight:trio", "good:guard", "plan:phases", "outro:rise"]);

  // a scene comes only when the report has something for it
  assert.equal(sceneOf(planStory(facts({ sevs: ["middel"] })), "good"), undefined);
  assert.equal(sceneOf(planStory(facts({ sevs: ["middel"] })), "plan"), undefined, "three empty phases are no plan");
  assert.equal(sceneOf(planStory(facts({ sevs: ["middel"] })), "chain"), undefined);
  assert.equal(sceneOf(planStory(facts({ sevs: ["middel"], tasks: [0, 1, 0] })), "plan"), "phases");
});

test("the tone is the worst severity, and its strength follows from how many points have it", () => {
  const of = (sevs, statuses) => { const plan = planStory(facts({ sevs, statuses })); return [plan.tone, plan.level, sceneOf(plan, "verdict")]; };
  assert.deepEqual(of(["kritiek"]), ["kritiek", 2, "alarm"]);
  assert.deepEqual(of(many("kritiek", 2)), ["kritiek", 3, "alarm"]);
  assert.deepEqual(of(["kritiek", "hoog"], ["deels_bevestigd"]), ["kritiek", 2, "alarm"], "partly proven counts as proven");
  assert.deepEqual(of(["kritiek", "hoog"], ["vermoedelijk"]), ["kritiek", 2, "breach"], "a critical point that is only suspected gets no cracked shield");
  assert.deepEqual(of(many("hoog", 2)), ["hoog", 1, "breach"]);
  assert.deepEqual(of(many("hoog", 3)), ["hoog", 2, "breach"]);
  assert.deepEqual(of(many("hoog", 6)), ["hoog", 3, "breach"]);
  assert.deepEqual(of([...many("middel", 5), ...many("laag", 30)]), ["middel", 2, "watch"], "only the worst severity is counted");
  assert.deepEqual(of(many("laag", 8)), ["laag", 2, "calm"]);
  assert.deepEqual(of(many("info", 3)), ["laag", 1, "calm"], "points that are only info are no reason for alarm");
  assert.deepEqual(of([...many("laag", 4), ...many("info", 4)]), ["laag", 2, "calm"], "low and info count together");
  for (const sev of ["kritiek", "hoog", "middel", "laag"]) assert.ok(RULES.level[sev][0] <= RULES.level[sev][1], sev);
});

test("the number of findings decides how they are counted, and how many get a card", () => {
  const count = (n) => sceneOf(planStory(facts({ sevs: many("middel", n) })), "count");
  assert.deepEqual([0, 1, RULES.tiles.large, RULES.tiles.large + 1, RULES.tiles.small, RULES.tiles.small + 1, 400].map(count), ["zero", "tiles-lg", "tiles-lg", "tiles-sm", "tiles-sm", "bars", "bars"]);
  const cards = (n) => sceneOf(planStory(facts({ sevs: many("laag", n) })), "spotlight");
  assert.deepEqual([0, 1, 2, 3, 40].map(cards), [undefined, "solo", "duo", "trio", "trio"]);
  assert.equal(sceneOf(planStory(facts({ host: "a".repeat(RULES.longHost) })), "intro"), "line");
  assert.equal(sceneOf(planStory(facts({ host: "a".repeat(RULES.longHost + 1) })), "intro"), "wrap", "a long name is set smaller and may run over two lines");
});

test("the scenes share the scroll in order and without gaps, and the report slides over the last one", () => {
  for (const given of [facts(), facts({ sevs: many("hoog", 7), good: 3, tasks: [1, 1, 1], chain: 2 }), facts({ sevs: many("laag", 300) })]) {
    const plan = planStory(given);
    assert.equal(plan.scenes[0].s0, 0);
    assert.equal(plan.scenes.at(-1).s1, 1);
    plan.scenes.slice(1).forEach((scene, i) => assert.ok(Math.abs(scene.s0 - plan.scenes[i].s1) < 1e-3, `${scene.id} starts where ${plan.scenes[i].id} ends`));
    for (const scene of plan.scenes) assert.ok(Math.abs(scene.gain * (scene.s1 - scene.s0) - 1) < 0.02, `${scene.id}: its progress runs from 0 to 1`);
    const sum = plan.scenes.reduce((all, scene) => all + scene.weight, 0);
    assert.ok(Math.abs(plan.len - (1 + sum)) < 0.05, "one screen for the stage, plus the scrolling of every scene");
    assert.ok(Math.abs(plan.cover - (1 - 1 / sum)) < 1e-3, "the report slides over the stage during the last screen of scrolling");
    assert.equal(plan.scenes.at(-1).id, "outro");
    assert.ok(plan.scenes.at(-1).s0 < plan.cover, "the last scene is there before the report covers it");
  }
  const few = planStory(facts({ sevs: many("laag", 5) })).scenes.find((scene) => scene.id === "count").weight;
  const lots = planStory(facts({ sevs: many("laag", 300) })).scenes.find((scene) => scene.id === "count").weight;
  assert.ok(lots > few && lots <= RULES.weight.count + RULES.countExtra.max, "many findings give the count a little more room, up to a limit");
});

// ------------------------------------------------- only what the report says

test("the intro of the example report says what the example report says", () => {
  const read = factsFromHtml(example);
  assert.equal(read.lang, "nl");
  assert.equal(read.host, "webshop.example");
  assert.deepEqual(read.counts, { kritiek: 1, hoog: 0, middel: 1, laag: 1, info: 0 });
  assert.deepEqual(read.findings.map((finding) => [finding.n, finding.sev, finding.status]), [[1, "kritiek", "bevestigd"], [2, "middel", "bevestigd"], [3, "laag", "vermoedelijk"]]);
  assert.equal(read.today.value, 1);
  assert.ok(read.good.value >= 1 && read.good.items.length === read.good.value);
  assert.ok(read.plan.phases.length === 3 && read.plan.phases[0].tasks.length >= 1);

  const story = renderStory(read);
  for (const said of [read.host, read.verdict.title, read.findings[0].title, read.findings[0].where, read.plan.phases[0].tasks[0], read.good.items[0], read.today.label]) {
    assert.ok(story.includes(said.replace(/&/g, "&amp;")), `the intro shows "${said}"`);
  }
  assert.match(story, /^<section class="story" data-story data-tone="kritiek" data-level="2" aria-label="Samenvatting in beeld"/);
  assert.equal((story.match(/<i data-sev="/g) || []).length, 3, "one tile per finding");
  assert.match(story, /<span data-story-count="3">3<\/span>/, "the number stands in the page itself, also where no script runs");
  assert.equal((story.match(/class="story__card"/g) || []).length, 3);
  assert.equal((story.match(/<a /g) || []).length, 1, "one link: skip to the report");
  assert.match(story, /<a class="story__skip" href="#top">Sla over/);
  assert.doesNotMatch(story, /\u2014|\p{Extended_Pictographic}/u, "no em dash and no emoji");
  assert.doesNotMatch(story, /<script|onclick|javascript:/i, "markup and inline styles only");
});

test("a text from the report is shown as text, never as markup", () => {
  const given = facts({ sevs: ["hoog"] });
  given.findings[0].title = 'A <b>bold</b> "claim" & more';
  given.verdict.title = "<img src=x onerror=alert(1)>";
  const story = renderStory(given);
  assert.ok(story.includes("A &lt;b&gt;bold&lt;/b&gt; &quot;claim&quot; &amp; more"));
  assert.doesNotMatch(story, /<img|<b>bold/);
});

test("the block goes in front of the top bar, once, and the rest of the page stays as it is", () => {
  const out = withStory(bare);
  assert.ok(hasStory(out) && !hasStory(bare));
  assert.equal(out.split(STORY_START).length - 1, 1);
  const end = out.indexOf(STORY_END) + STORY_END.length;
  assert.match(out.slice(end, end + 40), /^\r?\n<header class="topbar">/, "the top bar follows the block directly: the kit styles it as the report's first part");
  assert.equal(stripStory(out), bare, "taking the block out gives the page back, to the byte");
  assert.equal(withStory(out), out, "a second time changes nothing");
  assert.equal(withStory(out.replace(/Bestellingen van klanten liggen open/g, "Alles ligt open")).includes("Bestellingen van klanten liggen open"), false, "a stale intro is replaced, not kept");

  const other = "<!doctype html><title>x</title><p>Not a kit report</p>";
  assert.equal(withStory(other), other);
  assert.throws(() => factsFromHtml(other), StoryError);
});

test("the example report of the kit carries the intro its own content gives", () => {
  assert.ok(hasStory(example), "voorbeeld.html has the intro");
  assert.equal(withStory(example), example, "voorbeeld.html changed without its intro: run `node report-kit/story.mjs report-kit/voorbeeld.html`");
});

test("a report that contradicts itself gets no intro", () => {
  const legend = /<li data-sev="kritiek"><b>1<\/b>/;
  assert.match(bare, legend);
  assert.throws(() => withStory(bare.replace(legend, '<li data-sev="kritiek"><b>2</b>')), /story: the severity bar counts 2 "kritiek", the list has 1/);

  const stat = /(<use href="#i-shield-alert"\/><\/svg>[\s\S]*?class="stat__value"[^>]*data-count=")3(")/;
  assert.match(bare, stat);
  assert.throws(() => withStory(bare.replace(stat, "$14$2")), /story: the overview counts 4 findings, the list has 3/);

  // what the builder knows about the report it just made
  assert.throws(() => withStory(bare, { expect: { total: 4 } }), /story: expected 4 findings, read 3/);
  assert.throws(() => withStory(bare, { expect: { total: 3, counts: { kritiek: 0 } } }), /story: expected 0 "kritiek", read 1/);
  assert.equal(withStory(bare, { expect: { total: 3, counts: { kritiek: 1, hoog: 0, middel: 1, laag: 1, info: 0 } } }), withStory(bare));

  // "what went well": the number of the overview and the list under it
  const repelled = /(<use href="#i-shield-check"\/><\/svg>[^<]*<\/p>\s*<p class="stat__value"[^>]*data-count=")(\d+)(")/;
  const listed = Number(bare.match(repelled)[2]);
  assert.ok(listed >= 1);
  assert.throws(() => withStory(bare.replace(repelled, `$1${listed + 1}$3`)), new RegExp(`story: the overview counts ${listed + 1} repelled attacks, the list has ${listed}`));
  // with 0 the list holds one line that says so: that line is no repelled attack
  assert.equal(factsFromHtml(bare.replace(repelled, "$10$3")).good, null);

  assert.throws(() => stripStory(`${STORY_START}<section>`), /start marker of the intro without an end marker/);
  assert.throws(() => factsFromHtml(bare.replace('data-sev="kritiek" data-status', 'data-sev="rampzalig" data-status')), /unknown severity "rampzalig"/);
});

// --------------------------------------------------------------- the languages

test("the few words of its own exist in every report language", () => {
  assert.deepEqual([...STORY_LANGS].sort(), LANGS.map(({ code }) => code).sort());
  const labels = new Map();
  for (const { code } of LANGS) {
    const story = renderStory({ ...facts({ sevs: many("hoog", 5), good: 5, tasks: [1, 2, 0] }), lang: code });
    const label = story.match(/aria-label="([^"]+)"/)[1];
    const skip = story.match(/<a class="story__skip" href="#top">([^<]+)</)[1];
    const more = story.match(/<p class="story__more"[^>]*>([^<]+)</)[1];
    assert.ok(more.includes("2"), `${code}: "${more}" names how many more`);
    labels.set(code, `${label}|${skip}|${more}`);
    assert.doesNotMatch(story, /\u2014|\p{Extended_Pictographic}/u, code);
  }
  assert.equal(new Set(labels.values()).size, LANGS.length, "no language borrows the words of another");
});

// --------------------------------------------------------- stylesheet and script

const css = fs.readFileSync(path.join(KIT, "hackmywebsite-report.css"), "utf8").replace(/\r\n/g, "\n");
const js = fs.readFileSync(path.join(KIT, "hackmywebsite-report.js"), "utf8");

test("stylesheet and script ask the browser the same question, so exactly one of them moves the intro", () => {
  const question = "animation-timeline: view(block 0px)";
  assert.ok(css.includes(`@supports (${question})`), "CSS moves the intro where the browser has scroll timelines");
  assert.ok(css.includes(`@supports not (${question})`), "and stacks the scenes where it has none and no script runs");
  assert.ok(js.includes(`supports?.('${question}')`), "the script only takes over where CSS cannot");
  assert.match(css, /@media print \{\n  \.story \{ display: none !important; \}/, "print: the report without its intro");
  assert.doesNotMatch(css, /prefers-color-scheme|data-theme/, "a report is always light");
});

test("a number of the intro is plain text: nothing is laid over it and nothing cuts it", () => {
  const story = css.slice(css.indexOf("/* 8. story: the scroll intro"));
  assert.ok(story.length > 1000, "the intro has its own part of the stylesheet");
  // a colour gradient painted through the digits only reaches as far as their box, and cut them off
  assert.doesNotMatch(story, /background-clip|text-fill-color/, "no gradient is painted through text");
  const rule = (selector) => {
    const from = story.indexOf(`\n${selector} {`);
    assert.ok(from >= 0, selector);
    return story.slice(from, story.indexOf("}", from));
  };
  for (const selector of [".story__num", ".story__phase-count strong"]) {
    const body = rule(selector);
    assert.doesNotMatch(body, /overflow|clip-path|mask/, `${selector} is not clipped`);
    const font = body.match(/font: \d+ [^/;]+\/([\d.]+)(px)? /);
    assert.ok(font, `${selector} sets its own line`);
    const height = font[2] ? Number(font[1]) / parseFloat(body.match(/font: \d+ (?:clamp\()?(\d+)px/)[1]) : Number(font[1]);
    assert.ok(height >= 1.05, `${selector} has a line at least as high as its digits (${height})`);
  }
  // the one thing that is wiped in keeps room around its letters inside the mask
  assert.match(rule(".story__name"), /padding: \.16em \.1em \.2em;/);
});

test("the intro wears the look of the homepage: its display face for titles, square corners, no loud colour", () => {
  const story = css.slice(css.indexOf("/* 8. story: the scroll intro"));
  for (const selector of [".story__title", ".story__host", ".story__first b"]) {
    const from = story.indexOf(`\n${selector} {`);
    assert.ok(from >= 0, selector);
    assert.match(story.slice(from, story.indexOf("}", from)), /var\(--font-display\)/, `${selector} is set in the display face`);
  }
  assert.doesNotMatch(story, /var\(--r-(md|lg|xl)\)/, "corners are the small ones of the homepage");
  // a severity colours a small square or dot, never a surface
  assert.doesNotMatch(story, /--tint|--edge/);
  // the display face travels with the report (bundle.mjs writes the file into the page), in every weight the titles use
  assert.match(css, /@font-face \{\n  font-family: "Fraunces";\n  font-style: normal;\n  font-weight: 400 700;\n  font-display: swap;\n  src: url\("fonts\/fraunces-latin\.woff2"\) format\("woff2"\);\n\}/);
  assert.doesNotMatch(fs.readFileSync(path.join(KIT, "voorbeeld.html"), "utf8"), /family=Fraunces/, "so the page does not ask Google for it");
});

test("the intro is drawn in the blue of the logo: the shield, the big number and the small labels", () => {
  const story = css.slice(css.indexOf("/* 8. story: the scroll intro"));
  const rule = (selector) => {
    const from = story.indexOf(`\n${selector} {`);
    assert.ok(from >= 0, selector);
    return story.slice(from, story.indexOf("}", from));
  };
  assert.match(rule(".story"), /--st-accent: var\(--logo-blue\);/);
  for (const selector of [".story__num", ".story__eyebrow"]) assert.match(rule(selector), /color: var\(--st-accent\)/, `${selector} is blue`);
  assert.match(rule(".story__shield, .story__guard"), /color: rgb\(var\(--blue\)\)/, "the shield is drawn in blue");
  assert.match(rule(".story__stage"), /background: radial-gradient\([^;]*#FFFFFF 0%[^;]*#E6EEFF 100%\);/, "the stage is white, with the blue in its edges");
  // the tone of the verdict stays on the mark in the shield: the shield itself never turns red
  assert.match(rule(".story__mark"), /stroke: rgb\(var\(--tone\)\)/);
  assert.doesNotMatch(rule(".story__shield, .story__guard"), /--tone/);
});

test("an attack never flies through the text: not from below on an upright screen, not from the right on a wide one", () => {
  const story = renderStory(facts({ sevs: ["laag"], good: 9, tasks: [1, 0, 0] }));
  const shots = [...story.matchAll(/<i style="--ang-n:(-?\d+)deg;--ang-w:(-?\d+)deg;/g)].map((match) => [Number(match[1]), Number(match[2])]);
  assert.equal(shots.length, RULES.arrows, "as many attacks as the rules allow");
  // an angle is where the attack comes from: 0 is from the right, 90 from below, -90 from above
  const rad = (deg) => (deg * Math.PI) / 180;
  for (const [narrow, wide] of shots) {
    assert.ok(Math.sin(rad(narrow)) < 0.1, `${narrow} degrees does not come from below, where the text is on an upright screen`);
    assert.ok(Math.cos(rad(wide)) < 0.1, `${wide} degrees does not come from the right, where the text is on a wide screen`);
  }
  assert.equal(new Set(shots.map(([narrow]) => narrow)).size, shots.length, "each from its own side");
  assert.equal(new Set(shots.map(([, wide]) => wide)).size, shots.length);
  const guard = css.slice(css.indexOf("/* 8. story: the scroll intro"));
  assert.match(guard, /\.story__guard b \{ --ang: var\(--ang-n\);/, "upright is the rule");
  assert.match(guard, /\.story__guard i, \.story__guard b \{ --ang: var\(--ang-w\); \}/, "wide is the exception");
});

test("the still summary is the same for a browser without scroll timelines and for a reader who wants less motion", () => {
  const block = (opening) => {
    const from = css.lastIndexOf(opening);
    assert.ok(from >= 0, opening);
    return css.slice(from + opening.length, css.indexOf("\n}", from)).trim();
  };
  const noSupport = block("@supports not (animation-timeline: view(block 0px)) {").replaceAll("html:not(.js) ", "");
  const lessMotion = block("@media (prefers-reduced-motion: reduce) {").replace(" animation: none;", "");
  assert.equal(noSupport, lessMotion);
  assert.match(noSupport, /\.story__scene \{ --sq: \.78;/, "every element of a scene has moved in by then");
});

// ---------------------------------------------------------------- the bundler

test("the bundler gives a kit report its intro, and renews one that no longer fits", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hmw-report-story-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const name of ["hackmywebsite-report.css", "hackmywebsite-report.js"]) fs.copyFileSync(path.join(KIT, name), path.join(dir, name));
  fs.cpSync(path.join(KIT, "fonts"), path.join(dir, "fonts"), { recursive: true });
  let said = "";
  const bundle = (html) => {
    fs.writeFileSync(path.join(dir, "in.html"), html);
    const done = spawnSync(process.execPath, [path.join(KIT, "bundle.mjs"), path.join(dir, "in.html"), path.join(dir, "out.html")], { encoding: "utf8" });
    assert.equal(done.status, 0, done.stderr);
    said = done.stderr;
    return fs.readFileSync(path.join(dir, "out.html"), "utf8");
  };

  const fresh = bundle(bare);
  assert.equal(fresh.split(STORY_START).length - 1, 1, "a report written by hand gets the intro when it is bundled");
  assert.doesNotMatch(fresh, /<link rel="stylesheet" href="hackmywebsite-report\.css">|<script src="hackmywebsite-report\.js">/, "style and script are inside the file");
  assert.ok(fresh.includes(".story__stage") && fresh.includes("initStory"), "with the styles and the script of the intro");
  assert.deepEqual(factsFromHtml(fresh).counts, factsFromHtml(bare).counts, "the inlined script and stylesheet are no part of the facts");

  // The title face is inside the file as well: the portal shows a report without loading anything from outside.
  const face = fresh.match(/src: url\(data:font\/woff2;base64,([A-Za-z0-9+/=]+)\) format\("woff2"\);/);
  assert.ok(face, "the font is written into the page");
  const font = fs.readFileSync(path.join(KIT, "fonts", "fraunces-latin.woff2"));
  assert.ok(Buffer.from(face[1], "base64").equals(font), "byte for byte the file of the kit");
  assert.ok(font.equals(fs.readFileSync(path.join(REPO_ROOT, "apps", "web", "public", "fonts", "v1", "fraunces-latin.woff2"))), "which is the face the site itself serves");
  assert.doesNotMatch(fresh, /url\("fonts\//, "no address of a file beside the report is left");
  assert.equal(said, "", "and the bundler has nothing to warn about");
  assert.ok(fs.existsSync(path.join(KIT, "fonts", "LICENSE-fraunces.txt")), "the licence of the font is in the kit");
  // A kit without its font file still gives a report: a title then falls back to the reader's own serif.
  fs.renameSync(path.join(dir, "fonts"), path.join(dir, "fonts-away"));
  const without = bundle(bare);
  assert.match(said, /the font fonts\/fraunces-latin\.woff2 is missing/);
  assert.ok(without.includes('url("fonts/fraunces-latin.woff2")') && without.includes(STORY_START), "the report is whole, only the face is not in it");
  fs.renameSync(path.join(dir, "fonts-away"), path.join(dir, "fonts"));

  // the verdict of the report was rewritten after its intro was made
  const title = /(<h1 id="titel"[^>]*>)[^<]*/;
  assert.match(example, title);
  const renewed = bundle(example.replace(title, "$1Eén punt vraagt aandacht"));
  assert.equal(renewed.split(STORY_START).length - 1, 1);
  const story = renewed.slice(renewed.indexOf(STORY_START), renewed.indexOf(STORY_END));
  assert.ok(story.includes("Eén punt vraagt aandacht") && !story.includes("Bestellingen van klanten liggen open"));
});
