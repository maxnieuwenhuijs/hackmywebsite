// Deterministic check for the lenient parser used by the Overseer gate. No network, no scan.
// The real failure was a model writing `"why","reproduced"` instead of a value; the parser
// must repair that and keep every verdict.

import assert from "node:assert/strict";
import { parseJson, repairJsonText } from "../swarm.mjs";

const malformed = `{"overseer":{"verdicts":[
{"findingId":"F-01","verdict":"PROVEN","why","reproduced":"GET /x -> 200"},
{"findingId":"F-02","verdict":"PARTIAL","why":"no-op","reproduced":"PATCH /y -> 404",}
],"penalties":[],"summary":"done"},"thoughts":[],"tested":[]}`;

const repaired = JSON.parse(repairJsonText(malformed));
assert.equal(repaired.overseer.verdicts.length, 2);
assert.equal(repaired.overseer.verdicts[0].why, "");

const fenced = "Report\n```json\n" + malformed + "\n```";
const parsed = parseJson(fenced);
assert.ok(parsed, "parseJson returns a report after repair");
assert.equal(parsed.overseer.verdicts.length, 2);

const valid = parseJson('```json\n{"overseer":{"verdicts":[{"findingId":"F-1","verdict":"PROVEN"}]}}\n```');
assert.ok(valid);
assert.equal(valid.overseer.verdicts.length, 1);

const explorer = parseJson('```json\n{"findings":[],"coverage":{"complete":false}}\n```');
assert.ok(explorer);
assert.deepEqual(explorer.findings, []);

console.log("overseer-json-repair-selftest: all assertions passed");
