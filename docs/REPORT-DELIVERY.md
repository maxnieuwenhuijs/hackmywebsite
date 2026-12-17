# Sealed report delivery: 48h code + end-to-end encrypted reports

Requirement: the owner receives an email with a special code valid for 48 hours; the report files are encrypted so staff cannot read them; the owner downloads and decrypts with the code.

This document is the implementation contract. It is folded into `docs/HOSTING-PLAN.md` as Workstream I.

Status on 2026-12-02: the portal side is implemented in `apps/web` (`src/lib/report-bundle.ts`, `src/lib/report-delivery.ts`, `src/app/delivery`, `src/components/delivery-unlock.tsx`, `src/components/portal/report-key-setup.tsx`, `src/app/api/report-key`, `src/app/api/delivery`). Section 1 stands as written. The sections after it each have an "As built" note. Where the design text and the note differ, the note describes the code. The worker side (building the bundle, deleting plaintext) is described in `docs/WORKER-API.md` and `worker/README.md`.

## 1. What "even we cannot see the report" means (honest boundary)

The scan and the report are produced by our AI workers, so plaintext exists transiently during the run and during report generation. That is unavoidable without client-side report generation or a confidential-computing enclave, which are out of scope.

What we guarantee:
- After the run finishes, the delivered bundle (HTML, PDF, findings JSON, evidence index) is encrypted to a public key whose private half never reaches our servers.
- The plaintext bundle is created in a locked temp directory, encrypted, then securely deleted. It is never written to the artifact store, email, logs or backups in plaintext.
- Staff, support, and anyone with database or storage access can download only ciphertext. They cannot open a stored report.
- Email contains no findings, no report content, no evidence, and no target details beyond the domain.

What we must not claim:
- That the scanning process is zero-knowledge. Our agents and model provider process public target data and any data the scan retrieves.
- That we never hold plaintext. Plaintext exists in worker memory and on a locked temp disk between generation and encryption.

If a customer contractually requires zero-knowledge of all scan data, offer **sealed mode**: purge raw findings and transcripts immediately after the encrypted bundle is produced, accepting that support and report regeneration are unavailable.

As built, what the portal adds to this boundary (the wording above is unchanged):

- The private key is made in the customer's browser and reaches the server only in a form that is locked with the report passphrase (section 2). The passphrase never reaches the server, so the server holds the locked key and cannot use it.
- The delivery link plus the code returns ciphertext only. The locked private key is handed out only to the signed-in owner of the run. Anybody else needs the recovery kit file the customer saved.
- The portal stores, unsealed, what it shows live during a run: per finding the title, severity, status and endpoint, the briefings, and the swarm notes. These are readable by anyone with database access. The staff console does not display them: it shows how many findings a run has per severity. The sealed report is the full report with its evidence.
- Mail carries no finding titles, no evidence and no report content. Two kinds of mail say something about the result: a briefing mail gives the number of findings so far, and the mail about a clean result says that nothing of medium severity or higher was confirmed. The domain appears in mail.
- Sealed mode is not built.

## 2. Key management (customer-held)

At account setup, before the first paid run:
1. Browser generates an RSA-OAEP 3072 key pair with WebCrypto.
2. Customer chooses a **report passphrase** (minimum 12 characters; strength meter; no recovery by us).
3. The private key (PKCS#8) is exported and encrypted with AES-256-GCM using a key derived from the passphrase with PBKDF2-SHA-256 (600,000 iterations, 16-byte per-user salt).
4. The public key (SPKI, base64) and the encrypted private-key blob (ciphertext + salt + IV + tag) are stored server-side. The passphrase and derived key never leave the browser.
5. The customer downloads a **recovery kit** (the encrypted private-key blob + key id) and is warned: losing the passphrase makes old reports unrecoverable. Key rotation creates a new key id; old reports keep their old key id.

No server escrow, no master key, no admin decrypt. Support can only re-issue access codes, never read reports.

As built: implemented as described, in `apps/web/src/app/delivery/_lib/report-crypto.ts` (the browser side), `src/components/portal/report-key-setup.tsx`, `POST /api/report-key` and `saveReportKey()` in `src/lib/report-bundle.ts`.

- The server checks what it can without the passphrase. The public key must be RSA with 3072 to 4096 bits. The key derivation must use at least 600,000 rounds and a salt of at least 16 bytes. Anything weaker is refused.
- The recovery kit is a JSON file with the key id, the public key, the locked private key and the key-derivation settings. It never holds the passphrase. The download is offered as soon as the key exists and stays available on `/report-key`, also for earlier keys. It is recommended, not enforced.
- The page can check a passphrase, or a recovery kit file, against the key. That check runs in the browser and sends nothing.
- There is no passphrase change. A lost or unwanted passphrase is handled by replacing the key: the old key is retired, the new one records which key it replaced (`rotatedFrom`), reports sealed before stay sealed to the old key and open with the old passphrase, and the owner gets a mail about the replacement.
- The locked private key is given only to the signed-in owner of the run, by the delivery page and by `POST /api/delivery/<token>`. Anybody else loads the recovery kit file, which is read in the browser and never uploaded.

## 3. Artifact envelope

A completed run produces one ZIP bundle:

```
report.html
report.pdf
findings.json
evidence/index.json
scan-summary.json
```

As built: the portal accepts one sealed HTML document per run today (the envelope must say `contentType: text/html`). The ZIP with the PDF, the findings and the evidence index is still the target for the worker. After decryption the customer can save the HTML, make a ZIP in the browser (the HTML plus a manifest) and print to PDF.

Encryption:
- Random 32-byte AES-256-GCM file key.
- Encrypt the ZIP with AES-256-GCM (12-byte IV, 16-byte auth tag).
- Wrap the file key with the customer's RSA-OAEP public key (SHA-256).
- Store one envelope JSON. As built, this is the body the worker sends to `POST /api/worker/runs/:id/upload` (the first design had other field names):

```json
{
  "keyId": "rk_...",
  "envelope": {
    "version": 1,
    "alg": "AES-256-GCM",
    "keyAlg": "RSA-OAEP-256",
    "wrappedKey": "base64",
    "iv": "base64, 12 bytes",
    "tag": "base64, 16 bytes",
    "filename": "report.html",
    "contentType": "text/html",
    "plaintextSha256": "hex"
  },
  "ciphertext": "base64",
  "sha256": "hex, of the ciphertext"
}
```

- Verify `sha256` before decrypting. Any failure must show a clean error, not partial output. As built: the server checks the length and the SHA-256 of the stored file on every read and refuses to send a damaged one, and the browser checks the SHA-256 of the download, the authentication tag and `plaintextSha256` before it shows anything.
- Bundle size limit defaults to 250 MB; larger reports are split into parts with the same scheme. As built: the limit is 25 MB of ciphertext and there are no parts.
- Encrypted bundles live in object storage with server-side encryption as a second layer. The customer-facing path serves only ciphertext. As built: bundles are files in a directory on the web host (`REPORT_STORAGE_DIR`, a Docker volume in `deploy/`). There is no object storage yet. The customer-facing path serves only ciphertext.
- As built: the portal refuses an upload that is not a sealed bundle (wrong algorithms, wrong field lengths, a hash that does not match, a "ciphertext" that is readable text) or that is sealed to a key that is not the customer's active key (`validateBundleUpload()` in `src/lib/report-delivery.ts`). `docs/WORKER-API.md` has the full contract.

## 4. 48-hour delivery code

On report completion:
1. Generate a 12-character Crockford-base32 code (for example `K7QM-3XPD-9RTA`, 60 bits) and a separate high-entropy URL token. As built the token is not drawn at random: it is derived from the id of the delivery row with the server pepper (HMAC-SHA256), so the run page can show the signed-in owner the same link again without the link ever being stored.
2. Store only `HMAC-SHA256(server_pepper, code)` and `sha256(token)`; never store or log the raw code.
3. Set `expires_at = now + 48h`, `max_downloads = 5`, `max_attempts = 10`.
4. Email the owner a link to `/delivery/<token>` plus the code, the expiry timestamp, and the passphrase reminder. No report content in the email.
5. The code is single-purpose: it authenticates a download of ciphertext. It does not decrypt anything.
6. Rate-limit by IP, account and delivery id; constant-time comparison; lock and alert after max attempts. A leaked code exposes only encrypted bytes. As built: 8 tries per 10 minutes per network address and link, with no separate limit per account. After 10 wrong codes the code is locked and the owner gets a notification in the portal.
7. After expiry the code and token stop working. The encrypted report remains in the account; a logged-in owner can issue a new 48-hour code at any time (as built: at most 6 times per report per hour). Support cannot decrypt or preview it.

Resend / support path:
- Logged-in owner: "Email me a new code" (new code, new 48-hour window, old code invalidated).
- Support: can only trigger a reissue after account verification; audit-logged; cannot read report content. As built: staff trigger it on the customer page of the admin console (`/admin/customers/<id>`). The code and the link are mailed to the address of the account only. Staff never see either of them.

As built, how the counters work (`unlockDelivery()` in `src/lib/report-bundle.ts`, `src/components/delivery-unlock.tsx`):

- An unlock is one correct code exchanged for the ciphertext. A code allows 5 of them. The count moves with one conditional update, so requests that arrive together cannot squeeze in a sixth.
- The passphrase is tried on the key in the browser before the code is sent. A wrong passphrase therefore uses no unlock and is not counted anywhere. After a correct code the browser keeps the ciphertext, so a later mistake can be retried without another unlock.
- A wrong code is counted. The tenth locks the code. A locked, expired or used-up code is replaced by requesting a new one, which also ends the old code.
- Nothing is counted when the stored bundle is missing or fails its hash.
- The delivery mail expires with its code, and a newer code replaces an older mail that has not left yet. The mail body is removed from the outbox once the mail has left. A notification never holds the code or the link: it points at the run page.
- On a real host `DELIVERY_CODE_PEPPER` must be set to a real secret of 16 characters or more. Without it no code is issued or accepted. Changing it ends every outstanding code and link.
- Codes that expired or were locked more than 90 days ago are removed by the `retention` job, with their access events.

## 5. Customer flow

1. Email: "Your security assessment for `<domain>` is ready. Code valid until `<timestamp>`."
2. Open the link or enter the code on `/delivery`.
3. Browser fetches the envelope, asks for the report passphrase, decrypts the private key locally, unwraps the file key, decrypts the ZIP.
4. Actions: preview the HTML in a sandboxed iframe, open/download the PDF, download the ZIP, download the encrypted `.hmw.enc` for offline storage.
5. Wrong passphrase or tampered bundle: clear error; no partial file; attempt counter.
6. If the passphrase is lost: the report is unrecoverable. The UI offers a new run or a new report encrypted to a new key, with the data retention rules explained.

As built, the same six steps read:

1. The mail has the subject "Sealed report ready for `<domain>`" (or "New delivery code for `<domain>`"), the code, the moment it expires in UTC, how often it can be used, a button to `/delivery/<token>` and a reminder that the report passphrase is needed and that support never asks for it.
2. The customer opens the link. There is no `/delivery` page without a token: the code alone leads nowhere.
3. The page asks for the code and the passphrase. A signed-in owner already has the locked key in the page. Anybody else first loads the recovery kit file. The browser unlocks the private key with the passphrase, and only then sends the code and receives the ciphertext and the envelope. It unwraps the file key and decrypts the HTML.
4. Actions: preview the HTML in a sandboxed frame that runs the report's own scripts, so its intro, buttons, filters and risk map work as in the downloaded file; show that frame full screen; download the HTML exactly as it was sealed, download the PDF document of the report, and download a ZIP made in the browser. The ZIP unpacks to a folder with the HTML (`1 - View in your browser (best experience, interactive)`), a folder with the PDF (`2 - Report (PDF)`, left out for a report without one), a folder `_data (this is your data, keep it safe)` with a manifest of the hashes, and `START HERE - what is in this folder.html`: a short page with drawings that says what each folder is, in every language of the site, shown in the reader's own language (`apps/web/src/lib/report-zip.ts`; the texts are `reportZip` in `apps/web/messages`). The folder and file names are English and plain ASCII, so they unpack the same on every computer. The portal makes no PDF: the worker's typesetter (`report-kit/pdf.mjs`) sets it from the report that passed the gate and puts it inside the report HTML, as a data block at the very end, before the report is sealed. So the document travels under the same encryption and the server never sees it. The page takes it out in the browser (`embeddedReportPdf()` in `apps/web/src/app/delivery/_lib/report-crypto.ts`: only a block at the very end of the file, only base64 that is a whole PDF), shows the preview without it and hands it out as a file. A report without such a document (one made before the typesetter existed, or one in a language its fonts lack) gets Print / PDF instead: the preview prints itself, with every finding open. There is no download of the encrypted file. The page shows the SHA-256 of the sealed bundle and the id of the report key. The opened report fills the window: a slim bar above it has PDF (Print / PDF for a report without a document), full screen and a Download button, and behind that button are HTML, PDF, ZIP, the sentence about an unprotected copy, the hash and the key id.
5. A wrong passphrase gives a clear error before the code is sent and is not counted. A wrong code is counted. A tampered or damaged bundle gives a clear error and no partial output.
6. If the passphrase is lost, reports sealed to that key stay closed. The UI offers to replace the key for future reports and says what happens to the earlier ones. A new report for an old run means a new run.

The decrypted HTML is treated as hostile input, because it holds content from the scanned site. A content security policy is injected in front of the document (`hardenReportHtml()` in `apps/web/src/app/delivery/_lib/report-crypto.ts`): no network access, no forms, no frames, and a script runs only when the sha256 of its text is on `REPORT_SCRIPT_HASHES` (the three scripts of the report kit, older versions included) or is our own small frame script (`FRAME_HELPER`: Print / PDF of the page, links to a place in the report, which would otherwise leave the frame because a frame of about:srcdoc reads "#plan" as an address of the page around it, and the report's own "save as PDF" button: the frame may not hand out a file, so after a real click the script tells the page one fixed word, `hmw:pdf`, and the page, which listens only to its own preview frame, hands out the document or prints when there is none; a report that is a page by itself, the demo report, has no page to ask, and its button prints). A script or an event handler that a scanned site got into the report matches no hash and never runs. The frame is sandboxed with `allow-scripts allow-modals` and never `allow-same-origin`: the report has an origin of its own, so it cannot reach the page, its cookies or its storage, and it cannot open windows, submit forms or move the page. If the frame leaves the report anyway (a refresh, a link), the page shows the report again as a still page: every sandbox restriction, no script, and Print / PDF from a second frame without scripts, with the same policy.

A change to a script of the report kit (`report-kit/voorbeeld.html`, `report-kit/hackmywebsite-report.js`, the script at the end in `report_kit_build.mjs`) needs its new hash on `REPORT_SCRIPT_HASHES`, next to the old ones: `worker/report-frame.test.mjs` builds a report in every language and fails, with the hash to add, until it is there.

One thing in the still page is rewritten (`stillReportHtml()` in the same file), because no script is there to keep a link inside the report: a link of the report to one of its own sections (`href="#plan"`) becomes `about:srcdoc#plan`. A srcdoc frame inherits the address of the portal page, so the browser would read such a link as a link to the portal and try to load that inside the frame, which the portal refuses; the reader would be left with an empty frame. A `<base>` cannot solve this, because the frame also inherits the content policy of the portal page (`base-uri 'self'`). The live preview, the print copy and the downloads keep the report's own links.

## 6. Data model additions

- `user_keys(id, user_id, key_id, public_key_spki, encrypted_private_key, kdf_salt, kdf_iters, created_at, rotated_from, revoked_at)`
- `report_bundles(id, run_id, key_id, envelope_json, storage_key, sha256, bytes, created_at, plaintext_deleted_at)`
- `delivery_codes(id, bundle_id, user_id, code_hmac, token_hash, expires_at, max_downloads, downloads, attempts, locked_at, created_at, last_used_at, ip, user_agent)`
- `delivery_events(id, delivery_id, kind, ip, user_agent, created_at)` for audit.

As built: these are the Prisma models `UserKey`, `ReportBundle`, `DeliveryCode` and `DeliveryEvent` in `apps/web/prisma/schema.prisma`, with the fields above. `ReportBundle.storageKey` of a new bundle holds a file name, not a path, so the storage directory can be moved. `DeliveryEvent.kind` is one of `unlock`, `wrong_code`, `locked`, `bundle_missing` or `bundle_damaged`.

## 7. Email requirements

- From a dedicated subdomain with SPF, DKIM, DMARC and a monitored abuse mailbox.
- No findings, evidence or severity counts in the email.
- Link uses HTTPS; code is text, never a query parameter.
- Bounce handling: mark the email invalid, show "email bounced" in the account, allow the owner to update the address.
- Optional encrypted ZIP attachment only if under 10 MB and the customer enables it; the same passphrase is required.

As built (`apps/web/src/lib/email-sender.ts`, `src/app/api/webhooks/resend`):

- The delivery mail carries the domain, the code, the link and the expiry. It carries no findings, no evidence and no severity counts. The code is in the body, never in the link.
- The link is built from `AUTH_URL`, so it is HTTPS when that is the public https address of the portal.
- Bounce handling: Resend reports a bounce or a complaint to `/api/webhooks/resend`. The address goes on a suppression list and gets no further mail, the customer gets a notice in the portal, and the final report card on the run page says that the mail with the code did not arrive. This needs `RESEND_WEBHOOK_SECRET` and the webhook registered in Resend. A customer cannot change the address of the account in the portal yet.
- Attachments are not built.
- The sending domain with SPF, DKIM and DMARC, and the monitored abuse mailbox, are set up outside the code. They are open items in `docs/TODO.md` and `docs/ABUSE-RESPONSE.md`.

## 8. Edge cases

| Case | Behavior |
|---|---|
| Customer has no key at completion | Run can complete, but delivery is `pending_key`; email says "set your passphrase to receive the report"; no plaintext retained beyond the temp window |
| Code expired | Reissue from the account; encrypted bundle unchanged |
| Code leaked | Attacker can download ciphertext only; decryption still needs the passphrase |
| Passphrase forgotten | Unrecoverable; offer sealed-mode deletion or a new run |
| Key rotated | Old bundles keep old key id; decryption uses the old passphrase |
| Tampered or truncated bundle | SHA-256 mismatch; refuse to decrypt; alert |
| Very large bundle | Split into parts; same envelope per part; ZIP64 support |
| Mobile / no download manager | Streamed Blob download; no server-side decryption |
| Customer wants files emailed as attachments | Optional encrypted ZIP attachment under 10 MB; otherwise link only |
| Abuse / brute force | Attempt and rate limits; lock; alert; audit |
| Legal hold / deletion request | Delete ciphertext and codes; note that we cannot decrypt it either |

As built, per case:

- **Customer has no key at completion.** This cannot happen in the normal path, and there is no `pending_key` state. A run can only be queued with an active report key and is only handed to a worker while one exists. If the key is missing when the run is next in line, the run stays queued, the customer gets a mail that asks for a passphrase, and the run is cancelled at no cost after 7 days. An upload without an active key is refused, and a run cannot end as complete or partial without an uploaded bundle.
- **Code expired, code leaked, key rotated.** As in the table. A leaked link plus code gives ciphertext and no key.
- **Passphrase forgotten.** Reports sealed to that key stay closed. The customer can replace the key for future reports. Sealed-mode deletion is not built.
- **Tampered or truncated bundle.** The server refuses to send it, counts nothing against the code and writes an audit row (`bundle.integrity_failed`). The browser checks again before it shows anything. There is no alert beyond the audit row and the server log.
- **Very large bundle.** Not built: the limit is 25 MB of ciphertext and there are no parts.
- **Mobile.** The download is a Blob made in the browser. Nothing is decrypted on the server.
- **Attachments.** Not built: link and code only.
- **Abuse / brute force.** Rate limit per address and link, a lock after 10 wrong codes with a notice to the owner, and an access event for every unlock and every wrong code.
- **Legal hold / deletion request.** There is no tool for this in the portal. The retention job never deletes a report: it removes old codes and reports files without a row and rows without a file.

## 9. Acceptance tests

- Browser key setup, passphrase change, recovery-kit import.
- Encrypt/decrypt round trip for HTML, PDF, JSON; wrong passphrase fails cleanly.
- Tamper one byte in ciphertext; SHA-256/GCM fails; no partial output.
- Code: correct code works, wrong code counts an attempt, expiry blocks, max downloads blocks, lock after attempts, raw code never appears in DB/logs.
- After finalize, search the run directory, logs, email payloads and object store for a known report phrase: zero plaintext matches.
- Email content contains no findings/evidence/severity; contains code, expiry and passphrase reminder.
- Reissue invalidates the old code; audit rows written.
- Sealed mode deletes raw findings/transcripts after encryption and the report still decrypts.

As built: the portal side of this list is covered by the tests in `apps/web/tests` (`unit/sealed-crypto.test.mjs`, `unit/sealed-delivery.test.mjs`, `api/sealed-delivery.test.mjs`, `api/sealed-key.test.mjs`, `api/sealed-reissue.test.mjs`, `api/sealed-retention.test.mjs`, `e2e/sealed-delivery.spec.mjs`). They cover key setup in a browser, the recovery kit on a device that is not signed in, the encrypt and decrypt round trip, a wrong passphrase, tampered ciphertext, the code counters (correct, wrong, expired, used up, locked), that no raw code or link is stored, reissue with its audit row, key replacement and a report made of hostile HTML. Not covered because not built: a passphrase change, PDF and JSON inside the bundle, and sealed mode. The check of the worker's run directory and logs for plaintext belongs to the worker.

## 10. Dependencies and phasing

- Needs the account/DB/payments base from Workstream D (P1).
- Can be prototyped before P1 with fixture bundles and a local key pair.
- Ships with P1 for the first paying customers. Until then, the existing local portal may keep plaintext reports for the owner's own debug runs, clearly out of the customer path.
