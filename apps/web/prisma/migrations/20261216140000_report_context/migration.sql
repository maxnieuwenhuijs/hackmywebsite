-- Context taken from a previous report by the customer (the "context halen uit rapport" block on
-- the new-test form, src/lib/report-context.ts). Only the compact summary the browser extracted
-- from the report travels with the test: the portal keeps it on the order until the run is queued,
-- then on the run until the worker claims it, and clears it at that moment. Nothing of the report
-- is kept on our side; there is no server-side context of earlier runs any more.
-- Older runs and orders have no context (null).

ALTER TABLE `Run` ADD COLUMN `reportContext` JSON NULL;
ALTER TABLE `TestOrder` ADD COLUMN `reportContext` JSON NULL;
