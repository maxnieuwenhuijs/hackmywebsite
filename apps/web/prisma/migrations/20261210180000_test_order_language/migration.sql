-- The customer picks the language of the report before a test starts (owner decision of 10 December 2026). A test
-- that is paid at checkout keeps the choice on its order until its run is queued. Older orders stay English.

-- AlterTable
ALTER TABLE `TestOrder` ADD COLUMN `language` VARCHAR(191) NOT NULL DEFAULT 'en';
