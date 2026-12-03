-- The free retest included with a completed Pentest or Deep test (phase 2 of the fixed packages, src/lib/retests.ts).
-- Run.retestOfRunId names the run a retest belongs to. It is unique, so one test has at most one retest, also when
-- two requests arrive at the same moment. When the original run is deleted (with its account) the link goes to NULL.

-- AlterTable
ALTER TABLE `Run` ADD COLUMN `retestOfRunId` VARCHAR(191) NULL;

-- CreateIndex
CREATE UNIQUE INDEX `Run_retestOfRunId_key` ON `Run`(`retestOfRunId`);

-- AddForeignKey
ALTER TABLE `Run` ADD CONSTRAINT `Run_retestOfRunId_fkey` FOREIGN KEY (`retestOfRunId`) REFERENCES `Run`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
