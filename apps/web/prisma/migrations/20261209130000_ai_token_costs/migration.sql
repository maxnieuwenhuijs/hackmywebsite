-- AI provider usage on a run (admin cost tool, src/lib/ai-costs.ts).
-- The worker reports token counts and the model; the portal stores them and freezes the
-- provider cost in USD cents and the EUR conversion at that moment, so later price or FX
-- changes do not rewrite history.

ALTER TABLE `Run`
    ADD COLUMN `inputTokens` INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN `outputTokens` INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN `cacheReadTokens` INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN `aiModel` VARCHAR(120) NULL,
    ADD COLUMN `aiProvider` VARCHAR(40) NULL,
    ADD COLUMN `apiCostUsdCents` INTEGER NULL,
    ADD COLUMN `apiCostEurCents` INTEGER NULL,
    ADD COLUMN `aiUsdEurRate` DOUBLE NULL;
