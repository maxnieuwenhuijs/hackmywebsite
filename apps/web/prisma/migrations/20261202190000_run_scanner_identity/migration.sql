-- Additive only: two nullable columns on Run.
-- scannerUserAgent: the user agent the scanner used, reported by the worker. Quoted in abuse replies.
-- ownershipRetrySince: start of a streak of passing failures of the ownership re-check at claim.
ALTER TABLE `Run`
    ADD COLUMN `scannerUserAgent` VARCHAR(300) NULL,
    ADD COLUMN `ownershipRetrySince` DATETIME(3) NULL;
