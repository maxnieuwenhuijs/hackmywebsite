-- Additive only: the measured source address and the request log of a run (S2, D2, D3, D11).
-- sourceIpMeasured, sourceIpMeasuredAt: the address the portal measured for the run's traffic on the
--   worker's heartbeat, and when. Existing runs keep NULL, shown to the customer as "not measured".
-- sourceIpUnmeasuredBeats: heartbeats in a row without a measured address (two stop the run).
-- requestLogSummary: the summary of the uploaded request log (kept two years). requestLogAt: the last
--   upload, which dates the removal of the full JSONL file after 90 days; requestLogPurgedAt: when that
--   file was removed. The full log itself is a file next to the sealed reports, never a column.

-- AlterTable
ALTER TABLE `Run` ADD COLUMN `requestLogAt` DATETIME(3) NULL,
    ADD COLUMN `requestLogPurgedAt` DATETIME(3) NULL,
    ADD COLUMN `requestLogSummary` JSON NULL,
    ADD COLUMN `sourceIpMeasured` VARCHAR(64) NULL,
    ADD COLUMN `sourceIpMeasuredAt` DATETIME(3) NULL,
    ADD COLUMN `sourceIpUnmeasuredBeats` INTEGER NOT NULL DEFAULT 0;

-- CreateIndex
CREATE INDEX `Run_requestLogAt_idx` ON `Run`(`requestLogAt`);
