-- The customer chooses whether the next test takes the previous run's findings, advice and tested
-- areas along (handoff.mjs; the checkbox on the new-test form when the domain has an earlier test).
-- A paid test keeps the choice on its TestOrder until the run is queued, like its report language.
-- Older runs and orders keep the default: context on.

ALTER TABLE `Run` ADD COLUMN `priorContext` BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE `TestOrder` ADD COLUMN `priorContext` BOOLEAN NOT NULL DEFAULT true;
