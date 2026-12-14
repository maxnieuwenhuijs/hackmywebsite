// Host metrics the worker sends with every claim and heartbeat. The portal stores only
// numbers it can believe (apps/web/src/lib/capacity.ts), so this test checks that the
// real collector produces a plain object of sane numbers.
import assert from "node:assert/strict";
import test from "node:test";

import { collectHostMetrics } from "./host-metrics.mjs";

const KEYS = [
  "cpuCount",
  "load1",
  "load5",
  "load15",
  "memTotalBytes",
  "memAvailableBytes",
  "uptimeSeconds",
];

test("collectHostMetrics returns the seven numbers the portal expects", () => {
  const metrics = collectHostMetrics();
  assert.deepEqual(Object.keys(metrics).sort(), [...KEYS].sort());
  for (const key of KEYS) {
    assert.equal(typeof metrics[key], "number", `${key} is a number`);
    assert.ok(Number.isFinite(metrics[key]), `${key} is finite`);
  }
});

test("the values are inside the ranges the portal accepts", () => {
  const metrics = collectHostMetrics();
  assert.ok(Number.isInteger(metrics.cpuCount), "cpuCount is a whole number");
  assert.ok(metrics.cpuCount >= 1 && metrics.cpuCount <= 1024, `cpuCount ${metrics.cpuCount} is 1 to 1024`);
  for (const key of ["load1", "load5", "load15"]) {
    assert.ok(metrics[key] >= 0, `${key} is not negative`);
  }
  assert.ok(metrics.memTotalBytes > 0 && metrics.memTotalBytes <= 1e15, "memTotalBytes is a plausible size");
  assert.ok(metrics.memAvailableBytes > 0 && metrics.memAvailableBytes <= 1e15, "memAvailableBytes is a plausible size");
  assert.ok(metrics.uptimeSeconds >= 0, "uptimeSeconds is not negative");
});

test("two calls in a row both answer a complete object", () => {
  const first = collectHostMetrics();
  const second = collectHostMetrics();
  assert.deepEqual(Object.keys(first), Object.keys(second));
  assert.ok(second.memTotalBytes === first.memTotalBytes, "total memory does not change between calls");
});
