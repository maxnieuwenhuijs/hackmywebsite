-- Additive only: host capacity metrics on a worker (/admin/workers). The worker sends numbers only with
-- every claim and heartbeat (worker/host-metrics.mjs); src/lib/capacity.ts validates them before
-- worker-service.ts stores them here. hostMetricsAt is when they arrived. Both columns are nullable:
-- existing rows and older workers keep NULL, and the capacity view then falls back to the worker's
-- declared capabilities. A deploy during a running scan is safe: nothing is rewritten, nothing is read
-- by the run lifecycle.

-- AlterTable
ALTER TABLE `Worker` ADD COLUMN `hostMetrics` JSON NULL,
    ADD COLUMN `hostMetricsAt` DATETIME(3) NULL;
