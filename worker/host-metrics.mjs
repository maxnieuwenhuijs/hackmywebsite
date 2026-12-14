// Host metrics a worker reports to the portal with every claim and heartbeat.
// The portal stores them on the Worker row and turns them into the capacity view on
// /admin/workers (apps/web/src/lib/capacity.ts). Numbers only: no names, no paths and
// nothing that could identify a customer.
//
// The module is pure: it reads node:os and returns a plain object, so it can be tested
// without a portal, a database or a network.
import fs from "node:fs";
import os from "node:os";

/**
 * What the host looks like right now:
 *
 *   cpuCount          logical CPUs the scheduler sees
 *   load1/load5/load15 one, five and fifteen minute load average
 *   memTotalBytes     physical memory
 *   memAvailableBytes memory that may be handed to a new process right now: on Linux
 *                     /proc/meminfo MemAvailable (free memory plus reclaimable page cache),
 *                     with os.freemem() as the fallback on other platforms. Plain MemFree
 *                     would report a busy file-cache host as full and turn every host into
 *                     a false "host pressure".
 *   uptimeSeconds     seconds since the host booted
 *
 * The portal treats a value it cannot believe as "no metrics" and keeps the last good
 * numbers, so a wrong number here never stops this worker from claiming runs.
 */
/** MemAvailable from /proc/meminfo on Linux, os.freemem() elsewhere or when the read fails. */
function memAvailableBytes() {
  if (process.platform === "linux") {
    try {
      const info = fs.readFileSync("/proc/meminfo", "utf8");
      const match = /^MemAvailable:\s+(\d+)\s+kB$/m.exec(info);
      if (match) {
        const bytes = Number(match[1]) * 1024;
        if (Number.isFinite(bytes) && bytes > 0) return bytes;
      }
    } catch {
      // Fall through to os.freemem().
    }
  }
  return os.freemem();
}

export function collectHostMetrics() {
  const [load1, load5, load15] = os.loadavg();
  return {
    cpuCount: os.cpus().length,
    load1,
    load5,
    load15,
    memTotalBytes: os.totalmem(),
    memAvailableBytes: memAvailableBytes(),
    uptimeSeconds: os.uptime(),
  };
}
