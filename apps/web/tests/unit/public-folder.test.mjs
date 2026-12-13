// Everything in public/ is served to anyone, and the Docker image copies the whole folder.
// A report or an export dropped there by accident would be public. This test makes adding
// a file to public/ a decision: name it here.

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const PUBLIC_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "public");

const ALLOWED = [
  /^robots\.txt$/,
  /^favicon\.ico$/,
  /^(icon|apple-touch-icon)[\w.-]*\.(png|svg)$/,
  /^site\.webmanifest$/,
  // The fonts and the round flags of the language picker, fetched by scripts/fetch-site-assets.mjs, with the
  // licences they come under. tests/unit/site-assets.test.mjs holds the folders to what the site names.
  /^fonts\/v\d+\/[a-z0-9-]+\.woff2$/,
  /^fonts\/v\d+\/fonts\.css$/,
  /^fonts\/v\d+\/LICENSE-[a-z-]+\.txt$/,
  /^flags\/v\d+\/[a-z]{2}\.svg$/,
  /^flags\/v\d+\/LICENSE\.txt$/,
  // The picture of a shared link, one per language (src/lib/share-image.ts), drawn by scripts/make-share-images.mjs.
  /^og\/[a-z]{2}\.png$/,
  // Frames of the homepage scroll film: images only, never reports or data.
  /^scroll\/journey(-mobile)?\/\d{3}\.webp$/,
  // The logo mark in the header of every mail (src/lib/email-core.ts).
  /^email\/mark\.png$/,
  // The 3D models of the homepage scroll scene (src/components/scroll-scene-stage.ts), built from
  // models-src/ by scripts/build-models.mjs: meshes and textures only, by name.
  /^models\/(laptop|padlock|server-rack)\.glb$/,
  // The screens the guides show (src/lib/guides.ts), per language. scripts/capture-guide-screens.mjs
  // makes them in the local test stack from an example account that tests example.com: pictures only,
  // never of a customer's account or report. tests/unit/guides.test.mjs holds the folder to the
  // screens the guides name.
  /^guide-screens\/[a-z]{2}\/[a-z]+(-[a-z]+)*\.webp$/,
];

function filesUnder(dir, prefix = "") {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
    return entry.isDirectory() ? filesUnder(path.join(dir, entry.name), relative) : [relative];
  });
}

test("public/ holds only files that are meant to be public", () => {
  const unexpected = filesUnder(PUBLIC_DIR).filter((file) => !ALLOWED.some((pattern) => pattern.test(file)));
  assert.deepEqual(unexpected, [], `not on the allow list in tests/unit/public-folder.test.mjs: ${unexpected.join(", ")}`);
});

test("no report, export or data file can be on the allow list by accident", () => {
  for (const name of ["agent101-report.html", "agent101-report.pdf", "report.html", "export.csv", "dump.sql", "backup.zip", "notes.md"]) {
    assert.equal(ALLOWED.some((pattern) => pattern.test(name)), false, name);
  }
});
