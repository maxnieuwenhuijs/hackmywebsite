// The QR code on the staff authenticator setup page. It is drawn on our own server, so the TOTP
// secret never goes to an outside service. No QR decoder is in the dependencies, so these tests pin
// what a decoder needs: every dark module drawn exactly once, the finder squares in their corners,
// and a code small enough to read off a laptop screen.

import { test } from "node:test";
import assert from "node:assert/strict";
import { QR_QUIET_ZONE, qrModules, qrPath } from "../../src/lib/qr-svg.ts";
import { otpauthUri } from "../../src/lib/staff-2fa-core.ts";

// A long staff address gives the longest setup link we expect.
const SETUP_URI = otpauthUri("JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP", "first.last-security-team@hackmywebsite.ai");

// Reads the path back into a grid. Fails on anything but whole-module rectangles, or on overlap.
function gridFromPath(path, size) {
  const grid = Array.from({ length: size }, () => new Array(size).fill(false));
  let read = 0;
  for (const match of path.matchAll(/M(\d+) (\d+)h(\d+)v1h-(\d+)z/g)) {
    const [x, y, width, back] = match.slice(1).map(Number);
    assert.equal(back, width, "each rectangle closes on itself");
    for (let i = 0; i < width; i += 1) {
      assert.equal(grid[y][x + i], false, `module ${x + i},${y} is drawn twice`);
      grid[y][x + i] = true;
    }
    read += match[0].length;
  }
  assert.equal(read, path.length, "the path holds nothing but module rectangles");
  return grid;
}

test("the path fills exactly the dark modules of the code", () => {
  const modules = qrModules(SETUP_URI);
  assert.deepEqual(gridFromPath(qrPath(modules), modules.length), modules);
});

test("the finder squares sit in three corners, so no border hides inside the modules", () => {
  const modules = qrModules(SETUP_URI);
  const size = modules.length;
  assert.ok(modules.every((row) => row.length === size), "the code is square");
  const finderAt = (top, left) => {
    for (let r = 0; r < 7; r += 1) {
      for (let c = 0; c < 7; c += 1) {
        const ring = r === 0 || r === 6 || c === 0 || c === 6;
        const core = r >= 2 && r <= 4 && c >= 2 && c <= 4;
        assert.equal(modules[top + r][left + c], ring || core, `finder at ${top},${left}, module ${r},${c}`);
      }
    }
  };
  finderAt(0, 0);
  finderAt(0, size - 7);
  finderAt(size - 7, 0);
});

test("a setup link stays small enough to scan off a laptop screen", () => {
  const size = qrModules(SETUP_URI).length;
  // QR version 10 or lower: drawn at 192 pixels with the quiet zone, a module is about 3 pixels wide.
  assert.ok(size <= 57, `${size} modules a side`);
  assert.equal(QR_QUIET_ZONE, 4, "the quiet zone the QR standard asks for");
});
