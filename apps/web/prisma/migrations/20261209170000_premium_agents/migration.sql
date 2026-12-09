-- Premium agents on a run and its order (src/lib/packages.ts; benchmark 2026-12-09).
-- A premium order stores the premium price in its existing priceCents; the flag records the choice.
-- A premium run also records the provider model the worker must use (requestedModel).

ALTER TABLE `Run`
    ADD COLUMN `premium` BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN `requestedModel` VARCHAR(120) NULL;

ALTER TABLE `TestOrder`
    ADD COLUMN `premium` BOOLEAN NOT NULL DEFAULT false;
