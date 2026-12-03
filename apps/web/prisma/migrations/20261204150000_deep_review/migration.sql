-- The expert review of a Deep test (phase 3 of the fixed packages, src/lib/deep-review.ts).
-- RunReview holds the report of a Deep test, its free retest included, until a member of staff with the Ops or
-- Admin role has reviewed the findings and released it. One review per run (runId is unique).

-- CreateTable
CREATE TABLE `RunReview` (
    `id` VARCHAR(191) NOT NULL,
    `runId` VARCHAR(191) NOT NULL,
    `status` VARCHAR(191) NOT NULL DEFAULT 'waiting',
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `releasedAt` DATETIME(3) NULL,
    `releasedBy` VARCHAR(191) NULL,
    `note` TEXT NULL,

    UNIQUE INDEX `RunReview_runId_key`(`runId`),
    INDEX `RunReview_status_createdAt_idx`(`status`, `createdAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `RunReview` ADD CONSTRAINT `RunReview_runId_fkey` FOREIGN KEY (`runId`) REFERENCES `Run`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
