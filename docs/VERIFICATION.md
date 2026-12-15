# Second-opinion verification

Status date: 2026-11-13.

`verify_claims.mjs` is the mandatory second-opinion gate in the report pipeline. A scan report is not done without it. The verifier reads the scan output again with fresh eyes, reproduces every claim against the real evidence and blocks publication when the report says more than the evidence proves.

The verifier is deterministic and never uses the network. It does not run the scan again; it only reads the files in the scan directory.

## Rule of engagement

- A report is not done without the second opinion.
- Every confirmed high or critical claim needs independent reproduction: at least two independent evidence items or agents.
- An impact claim (data retrieval, PII exposure, a write action) needs a positive result from a controlled test. Without it the finding is reported as partially confirmed or suspected.
- Use controlled test data only. Never collect or include real customer records.
- A HMW test flag that the scan agent writes itself is not proof. Only a flag returned by the target in a real tool response is earned evidence.
- `--force` exists for internal rebuilds only. Never use it for a customer report.

## Two gates

A report needs two independent gates:

| Gate | When | What it does |
|---|---|---|
| In-run Overseer | During the swarm: mid-run after round 2 and a final pass before `COMPLETE` | The swarm leader re-proves high and critical claims with its own safe requests. `findings.json` keeps only `PROVEN` (`CONFIRMED`) and `PARTIAL` (`SUSPECTED`) findings; rejected and unaudited claims are archived in `overseer.json`, and duplicates are folded into their primary (`DUPLICATE`, see `docs/OVERSEER.md`) |
| Deterministic `verify_claims.mjs` | After the run: claims phase after `evidence_build.mjs`, copy phase after `report_ai.mjs` | Re-checks the approved findings against the evidence index, then blocks a report that says more than the evidence supports |

Consequences:

- `findings.json` contains only findings the Overseer approved. Rejected and unaudited claims never reach this verifier.
- A swarm run is not report-ready until the Overseer pass has run, and the report is not publishable until the copy-phase audit for the requested language passes.
- An all-rejected run leaves `findings.json` empty; `report_ai.mjs` accepts a verified zero-findings scan so a clean report is still possible, and the deterministic verifier remains the backstop.
- A failed or empty Overseer pass keeps the findings and sets `state.overseer.failed`; the deterministic gate is then the only gate.
- The swarm roster is budget-aware: three core lanes up to ten specialist lanes, plus the Overseer on every tier. More lanes can supply more independent observations for the `single-opinion` rule, but only Overseer-approved findings reach this verifier and the deterministic checks themselves are unchanged.

See `docs/OVERSEER.md` for the in-run gate and `INSTRUCTIONS.md` section 7.13 for the full workflow.

## Pipeline

```text
evidence_build.mjs
  -> verify_claims.mjs <scan-dir>                        claims phase, advisory for the writer
  -> report_ai.mjs <scan-dir> --lang <code>
  -> verify_claims.mjs <scan-dir> --copy [--lang <code>] copy phase, blocking
  -> advisor.mjs <scan-dir> --lang <code>
  -> report_kit_build.mjs <scan-dir> --lang <code>
  -> report-kit/bundle.mjs <in.html> <out.html>
```

Usage:

```text
node verify_claims.mjs <scan-dir> [--copy] [--lang <code>] [--force] [--json]
```

| Option | Meaning |
|---|---|
| `--copy` | Run the copy phase after the claims phase |
| `--lang <code>` | Copy phase only: audit only `content.<code>.json`. A missing file is then a block issue. Without `--lang` every `content.<lang>.json` that exists is audited |
| `--force` | Copy phase only: report the block issues but exit `0`; internal rebuilds only |
| `--json` | Also print a compact machine-readable summary for the server or CI |

### Claims phase

`node verify_claims.mjs <scan-dir>` reads `findings.json` and `evidence.json` and writes `verification.json` plus the human-readable `verification.md` next to them. `scan.json` provides the scan id and target. A missing `findings.json` or `evidence.json` exits `2`.

`findings.json` already contains only the findings the in-run Overseer approved as `PROVEN` or `PARTIAL`. The claims phase re-checks those claims deterministically; it never sees rejected or unaudited claims.

For every source finding the claims phase derives:

- **mechanism**: a network evidence item against the claimed endpoint with a real response, not a `401`.
- **claim tokens**: strong tokens are `NO_*` business codes and ratios such as `14/14`. A strong token that is missing from all real network results downgrades the finding to `partial`. Weak tokens (quoted JSON keys and camelCase or PascalCase payload fields) are checked too, but a missing weak token only produces a warning. HMW flags are not claim tokens: they are audited separately as earned vs unearned.
- **verdict**: `supported`, `partial` or `unsupported`, with a `recommendedStatus` for the report writer.
- **independent reproduction**: network evidence items and the agents that produced them. A confirmed high or critical claim with fewer than two independent agents gets a `single-opinion` warning.
- **earned vs unearned flags**: a flag is earned only when the flag string appears in a real network tool response. Self-declared flags and flags from local file reads are listed as unearned.
- **issues**: `block` or `warn` findings, for example `flag-not-earned`, `claim-not-reproduced`, `impact-not-proven`, `no-network-evidence`, `single-opinion`, `status-overclaimed`.

An `evidence.json` older than `findings.json` warns in the claims phase and blocks the copy phase.

The claims phase is advisory for the report writer. It exits `0`, always writes `publishable: false` and sets `advisoryOnly: true`.

### Writer gate

`report_ai.mjs` exits `2` without `verification.json`. The `--allow-unverified` flag bypasses this for a backfill run only; the copy phase still blocks publication.

The writer must follow the verifier:

- use `recommendedStatus`, never a stronger status
- a `partial` or `unsupported` claim may not be written as confirmed
- a `partial` or `unsupported` claim may not claim data retrieval or impact

### Copy phase

`node verify_claims.mjs <scan-dir> --copy` audits the generated `content.<lang>.json` files. It checks:

- the report status does not exceed `recommendedStatus` (`copy-status-overclaimed`)
- every non-`bevestigd` item has a `status_note` saying what is proven and what is not (`copy-missing-status-note`)
- a retrieval or impact sentence has a hedge in the same sentence (`copy-overclaim`, the patterns are in `no-overclaims.mjs`). `report_ai.mjs` already puts one in where the writer left it out: one sentence must not stop a whole report
- `src_n` coverage: every source finding is summarised (`copy-coverage`, warning)
- every language requested with `--lang` has a content file (`copy-missing`)

An unearned flag in the scan is repeated as a warning so the builder hides it. Block issues set `summary.publishable` to `false` and make the copy phase exit `1`. The local server (`server.mjs`) runs the pipeline in this order for each report request: `evidence_build.mjs`, `verify_claims.mjs`, `report_ai.mjs`, `verify_claims.mjs --copy --lang <code>`, `advisor.mjs`, `report_kit_build.mjs`, `report-kit/bundle.mjs`.

### Builder gate

`report_kit_build.mjs` refuses unless `verification.json` is a copy-phase audit (`phase: "copy"`) that includes the requested `--lang` and passed. The `--force` flag bypasses the check for internal rebuilds only.

The builder only renders flags the verifier marked as earned for that finding. Unearned flags, the `Testflag:` note and the `Testbewijs` section are hidden when no earned flags exist.

## Verdicts and report status

| Verdict | Meaning | Report status |
|---|---|---|
| `supported` | The mechanism and the claim tokens are reproduced in target responses, and any claimed impact is proven. | `bevestigd` |
| `partial` | The mechanism is reproduced but the impact or data exposure is not, or a strong claim token is missing. | `deels_bevestigd` |
| `unsupported` | No real network observation of the claimed behaviour was found. | `vermoedelijk` |

`recommendedStatus` is the maximum status the report may use. A source claim that `findings.json` already marks as suspected is capped at `vermoedelijk`. The copy phase blocks any `content.<lang>.json` that exceeds `recommendedStatus`.

## verification.json schema

Schema version 1. `verification.json` is written next to `findings.json`; `verification.md` is the Dutch-language Markdown summary of the same run. The example below is abridged: `claims.verdicts` repeats the full `findings` array and the issue and flag lists are shortened.

```json
{
  "version": 1,
  "scanId": "scan-mweotncp-f302a4",
  "target": "https://example.test",
  "phase": "copy",
  "builtAt": "2026-11-13T10:00:00.000Z",
  "evidenceBuiltAt": "2026-11-13T09:55:00.000Z",
  "language": "all",
  "summary": {
    "findings": 3,
    "supported": 1,
    "partial": 1,
    "unsupported": 1,
    "flagsEarned": 0,
    "flagsUnearned": 4,
    "blocking": 1,
    "warnings": 2,
    "publishable": false,
    "advisoryOnly": false
  },
  "claims": {
    "verdicts": [],
    "flags": { "declared": [], "earned": [], "unearned": [] },
    "issues": []
  },
  "copy": {
    "languages": ["nl"],
    "issues": [],
    "publishable": false
  },
  "findings": [
    {
      "index": 1,
      "id": "F-1",
      "title": "Receipt lookup exposes orders",
      "severity": "high",
      "claimStatus": "CONFIRMED",
      "verdict": "partial",
      "recommendedStatus": "deels_bevestigd",
      "evidenceItems": 6,
      "networkItems": 2,
      "independentAgents": ["mapper"],
      "earnedFlags": [],
      "unearnedFlags": ["HMW{receipt_...}"],
      "issues": []
    }
  ],
  "issues": [],
  "publishable": false
}
```

| Field | Meaning |
|---|---|
| `version` | Schema version, currently `1` |
| `scanId`, `target`, `builtAt` | Scan identity and verdict timestamp |
| `phase` | `claims` or `copy` |
| `evidenceBuiltAt` | Build timestamp of the evidence index used |
| `language` | `null` in the claims phase, the `--lang` code or `all` in the copy phase |
| `summary.findings` | Number of source findings checked |
| `summary.supported`, `partial`, `unsupported` | Verdict counts |
| `summary.flagsEarned`, `flagsUnearned` | Target-returned flags vs self-declared flags |
| `summary.blocking`, `warnings` | Issue counts by level |
| `summary.publishable` | `false` in the claims phase; set by the copy phase |
| `summary.advisoryOnly` | `true` in the claims phase |
| `claims.verdicts`, `claims.flags`, `claims.issues` | Claims-phase detail |
| `findings[].index` | 1-based source finding number; the report `src_n` uses the same numbering |
| `findings[].claimStatus` | Normalised source status: `CONFIRMED`, `SUSPECTED` or `UNDECLARED` |
| `findings[].verdict` | Verifier verdict: `supported`, `partial` or `unsupported` |
| `findings[].recommendedStatus` | Maximum status for the report copy |
| `findings[].evidenceItems`, `networkItems` | Indexed evidence items and the real network subset |
| `findings[].independentAgents` | Agents that produced an independent network observation |
| `findings[].earnedFlags`, `unearnedFlags` | Flags the builder may render vs flags it must hide |
| `findings[].issues[]` | `{ code, level, message }` with `level` `block` or `warn` |
| `copy` | `null` in the claims phase; `{ languages, issues, publishable }` after the copy phase |
| `issues` | All claim and copy issues combined |

`summary.publishable` and the top-level `publishable` are only final after the copy phase. A report may be published only when the copy phase exits `0` and both are `true`.

## Exit codes

| Situation | Exit |
|---|---|
| Claims phase completed; `verification.json` and `verification.md` written | `0` |
| Copy phase completed with no block issues | `0` |
| Copy phase blocked; report may not be published | `1` |
| Copy phase with `--force`; issues are reported but do not block | `0` |
| Usage error, or missing `findings.json` or `evidence.json` | `2` |

A missing `content.<lang>.json` in the copy phase is a block issue (`exit 1`), not a usage error, so the server's error message points at `report_ai.mjs`.

## How to run

Full local pipeline for one language:

```powershell
$d = "scans/<scan-id>"
node evidence_build.mjs $d
node verify_claims.mjs $d
node report_ai.mjs $d --lang nl
node verify_claims.mjs $d --copy --lang nl
node advisor.mjs $d --lang nl
node report_kit_build.mjs $d --lang nl
node report-kit/bundle.mjs "$d\rapport.nl.src.html" "$d\rapport.nl.html"
```

Without `--lang` the copy phase audits every `content.<lang>.json` present. The builder only accepts a copy audit that includes the language being built, so pass `--copy --lang <code>` for the language you are about to publish. When you add a language later, run the copy phase again before building that report.

Extra checks:

```powershell
node verify_claims.mjs $d --copy --lang en --json
```

Publishing checklist:

1. Claims phase exits `0`.
2. The report copy is generated.
3. Copy phase exits `0` for the language being published and `summary.publishable` is `true`.
4. `report_kit_build.mjs` and `report-kit/bundle.mjs` succeed.
5. Only then deliver the report.

## Troubleshooting

| Problem | Check |
|---|---|
| `report_ai.mjs` exits `2` | `verification.json` is missing; run the claims phase first. `--allow-unverified` is for backfill runs only |
| `report_kit_build.mjs` refuses to publish | The copy phase was not run or was blocked; run `verify_claims.mjs <scan-dir> --copy` and read `verification.md`. `--force` is for internal rebuilds only |
| Copy phase exits `1` | Block issues in `verification.md`: `copy-status-overclaimed`, `copy-missing-status-note`, `copy-overclaim`, `copy-missing`, `stale-evidence` |
| `copy-missing` for one language | `content.<lang>.json` does not exist; run `report_ai.mjs <scan-dir> --lang <code>` first or drop `--lang` |
| HMW flags are missing from the report | The verifier marked them unearned; only flags returned by the target are rendered |
| Block issue "stale evidence" | `evidence.json` is older than `findings.json`; rerun `evidence_build.mjs`, then the claims and copy phases |
| Verifier exits `2` | Wrong scan directory, or a missing `findings.json` or `evidence.json`. Run `node evidence_build.mjs <scan-dir>` |
| `verification.json` was not updated | Check the file mtime; the verifier writes next to `findings.json` |
| `single-opinion` warning | A confirmed high or critical claim was reproduced by fewer than two independent agents; reproduce it independently before publishing |

## Related docs

- `docs/OVERSEER.md`
- `docs/REPORT-AI.md`
- `docs/REPORT-DELIVERY.md`
- `INSTRUCTIONS.md`
- `README.md`
