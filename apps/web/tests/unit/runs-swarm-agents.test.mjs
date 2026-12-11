// What a stored worker event may become on the customer's screen.

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { MAX_TAG_CHARS, MAX_THOUGHT_CHARS, SWARM_AGENTS, getSwarmAgent, noteText, thoughtFromEvent } from "../../src/lib/swarm-agents.ts";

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
  const t = (key, values) => `${key} ${values.message}`;
  for (const key of ["budget", "stalled"]) {
    assert.ok(runner.includes(`queueThought('${texts[key]}'`), `the runner says: ${texts[key]}`);
    assert.equal(noteText(texts[key], t), `scanner.${key} `);
  }
  assert.ok(runner.includes(`queueThought(\`${texts.error.replace("{message}", "${")}`));
  assert.equal(noteText(texts.error.replace("{message}", "connection reset"), t), "scanner.error connection reset");
  assert.equal(noteText("Mapping the API surface.", t), "Mapping the API surface.");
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
