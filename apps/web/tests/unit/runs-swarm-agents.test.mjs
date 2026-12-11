// What a stored worker event may become on the customer's screen.

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { MAX_TAG_CHARS, MAX_THOUGHT_CHARS, SWARM_AGENTS, getSwarmAgent, goalText, noteText, thoughtFromEvent } from "../../src/lib/swarm-agents.ts";

const at = new Date("2026-12-02T10:00:00.000Z");
const event = (payload, seq = 1) => ({ id: `event-${seq}`, seq, payload, createdAt: at });

test("a thought keeps its agent, text, tag and importance", () => {
  assert.deepEqual(thoughtFromEvent(event({ agent: "Chain", text: "  Three flaws compose into a chain.  ", tag: "warning", important: true }, 7)), {
    id: "event-7",
    seq: 7,
    agent: "chain",
    text: "Three flaws compose into a chain.",
    important: true,
    tag: "warning",
    createdAt: "2026-12-02T10:00:00.000Z",
  });
});

test("only a real true marks a note as important", () => {
  for (const important of ["true", 1, "yes", null, undefined]) {
    assert.equal(thoughtFromEvent(event({ text: "note", important })).important, false);
  }
});

test("something that is not a note is not shown", () => {
  for (const payload of [null, undefined, "text", 42, [], ["text"], {}, { text: "" }, { text: "   " }, { text: 12 }, { message: "no text field" }]) {
    assert.equal(thoughtFromEvent(event(payload)), null, JSON.stringify(payload));
  }
});

test("a note is a remark, not a document: long text and long tags are cut", () => {
  const thought = thoughtFromEvent(event({ text: "x".repeat(50_000), tag: "t".repeat(500), agent: "a".repeat(500) }));
  assert.equal(thought.text.length, MAX_THOUGHT_CHARS);
  assert.equal(thought.tag.length, MAX_TAG_CHARS);
  assert.equal(thought.agent.length, 40);
});

test("markup in a note stays text", () => {
  const thought = thoughtFromEvent(event({ text: '<script>alert(1)</script><img src=x onerror="alert(2)">', tag: "<b>" }));
  assert.equal(thought.text, '<script>alert(1)</script><img src=x onerror="alert(2)">');
  assert.equal(thought.tag, "<b>");
});

test("what the runner itself says is shown in the customer's language, and the scanner's own words as they are", () => {
  const texts = JSON.parse(fs.readFileSync(new URL("../../messages/en.json", import.meta.url), "utf8")).portal.swarm.scanner;
  const runner = fs.readFileSync(new URL("../../../../worker/scan-adapter.mjs", import.meta.url), "utf8");
  const t = (key, values) => [key, ...Object.values(values)].join(" ");
  for (const key of ["budget", "stalled"]) {
    assert.ok(runner.includes(`queueThought('${texts[key]}'`), `the runner says: ${texts[key]}`);
    assert.equal(noteText({ text: texts[key], tag: "warning" }, t), `scanner.${key}`);
  }
  assert.ok(runner.includes(`queueThought(\`${texts.error.replace("{message}", "${")}`));
  assert.equal(noteText({ text: texts.error.replace("{message}", "connection reset"), tag: "warning" }, t), "scanner.error connection reset");
  assert.equal(noteText({ text: "Mapping the API surface.", tag: "scan" }, t), "Mapping the API surface.");
});

test("what the agents report is shown in the customer's language", () => {
  const texts = JSON.parse(fs.readFileSync(new URL("../../messages/en.json", import.meta.url), "utf8")).portal.swarm.scanner;
  const t = (key, values = {}) =>
    texts[key.replace("scanner.", "")].replace(/\{(\w+)\}/g, (_, name) => {
      assert.ok(values[name] !== undefined, `${key} has no value for ${name}`);
      return values[name];
    });
  // The sentences are taken from the runner itself: when it words one differently, this test says so.
  const runner = fs.readFileSync(new URL("../../../../worker/scan-adapter.mjs", import.meta.url), "utf8");
  const said = [...runner.matchAll(/queueThought\(\s*(`(?:[^`\\$]|\$(?!\{)|\$\{(?:[^`{}]|`[^`]*`|\{[^{}]*\})*\})*`)/g)].map((m) => m[1]);
  const say = (start, names) => {
    const sentence = said.find((text) => text.includes(start));
    assert.ok(sentence, `the runner has no sentence with "${start}"`);
    return new Function(...Object.keys(names), `return ${sentence}`)(...Object.values(names));
  };
  const lane = { title: "Access-control breaker", round: 1, retry: 0, what: "no findings", error: "" };
  const gate = { pass: "final", total: 4, proven: 2, partial: 1, rejected: 1 };
  const shown = (start, names, tag) => noteText({ text: say(start, names), tag }, t);

  const start = "The scan of example.com has started. The agents report in as they begin and when they finish.";
  assert.equal(shown("The scan of", { URL, url: "https://example.com/" }, "start"), start);
  assert.equal(shown(" started", lane, "agent"), "Started.");
  assert.equal(shown(" started", { ...lane, retry: 2 }, "agent"), "Started.");
  assert.equal(shown(" started", { ...lane, round: 3 }, "agent"), "Started in round 3.");
  assert.equal(shown(" started", { ...lane, round: 3, retry: 1 }, "agent"), "Started in round 3.");
  assert.equal(shown(" finished: ", lane, "agent"), "Finished. Findings: 0.");
  assert.equal(shown(" finished: ", { ...lane, what: "1 finding" }, "finding"), "Finished. Findings: 1.");
  for (const error of ["terminated without findings - area may be clean", "terminated: did not meet its success test"]) {
    assert.equal(shown(" finished: ", { ...lane, what: "3 findings", error: ` ${error}.` }, "finding"), "Finished. Findings: 3.");
  }
  for (const error of ["stalled - killed", "budget slice exhausted", "terminated: no report produced"]) {
    assert.equal(shown(" finished: ", { ...lane, error: ` ${error}.` }, "agent"), "Stopped. Findings: 0.");
  }
  assert.equal(shown("The Overseer", gate, "warning"), "Findings checked. Proven: 2. Partly proven: 1. Rejected: 1.");
  assert.equal(shown("The Overseer", { ...gate, pass: "", total: 1 }, "overseer"), "Findings checked. Proven: 2. Partly proven: 1. Rejected: 1.");

  // An older run named the budget and the steps. A customer does not see what a scan costs us there either.
  for (const [text, words] of [
    ["The scan of example.com started with a budget of $86.09. The lanes report in as they start and when they finish.", start],
    ["Surface mapper finished after 41 steps: 2 findings.", "Finished. Findings: 2."],
    ["Impact prover finished after 1 step: no findings. budget slice exhausted.", "Stopped. Findings: 0."],
    ["Budget reached. The scanner stops probing and writes its report from what it already observed.", texts.budget],
  ]) {
    assert.equal(noteText({ text, tag: "agent" }, t), words);
  }

  // The scanner's own words stay the scanner's, whatever they look like.
  assert.equal(noteText({ text: "The upload test started.", tag: "scan" }, t), "The upload test started.");
  assert.equal(noteText({ text: "The admin route checks the role claim in the request body.", tag: "warning" }, t), "The admin route checks the role claim in the request body.");
});

test("what an agent sets out to do is shown in the customer's language, not in the words of its instruction", () => {
  const { goals } = JSON.parse(fs.readFileSync(new URL("../../messages/en.json", import.meta.url), "utf8")).portal.swarm;
  const t = (key) => (Object.hasOwn(goals, key.replace("goals.", "")) ? goals[key.replace("goals.", "")] : `portal.swarm.${key}`);
  const swarm = fs.readFileSync(new URL("../../../../swarm.mjs", import.meta.url), "utf8");
  const roles = [...swarm.matchAll(/^    id: '(\w+)',\r?\n    title: /gm)].map((m) => m[1]);
  assert.ok(roles.length >= 11, `the roles of the scanner: ${roles}`);
  for (const role of roles) {
    assert.ok(goals[role], `portal.swarm.goals.${role} is missing`);
    assert.equal(goalText(role, "Break access control. This is the highest-value role.", t), goals[role]);
  }
  for (const unknown of ["nobody", "swarm", "constructor"]) assert.equal(goalText(unknown, "Look around.", t), "Look around.");
});

test("a note from an agent the page does not know is not credited to another agent", () => {
  assert.equal(getSwarmAgent("mapper").name, "Mapper");
  assert.equal(getSwarmAgent("overseer").name, "Overseer");
  for (const unknown of ["", "nobody", null, undefined, "MAPPER "]) {
    const agent = getSwarmAgent(unknown);
    assert.equal(agent.name, "Swarm");
    assert.ok(!SWARM_AGENTS.includes(agent));
  }
  assert.equal(thoughtFromEvent(event({ text: "note" })).agent, "swarm");
});
