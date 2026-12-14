-- Referral programme (docs/REFERRAL-PLAN.md, owner decisions 2026-12-14, src/lib/referrals.ts).
-- A partner (Referrer) gets one or more links (/r/<code>); a visit is a click with a keyed hash of
-- the address, never the address itself; a new account is attributed once from the hmw_ref cookie;
-- each settled run of an attributed account writes one ReferralFee row in the settlement transaction;
-- a manual payout groups PENDING fee rows and marks them PAID.
--
-- Additive only: new tables, new nullable columns on User, new indexes. No existing row is rewritten and
-- nothing outside the referral tables is read by the run lifecycle. Deleting a customer account deletes
-- its runs (S3a), so ReferralFee.runId is a plain unique reference without a foreign key and the fee
-- rows stay for the payout records.

-- AlterTable
ALTER TABLE `User`
    ADD COLUMN `referrerId` VARCHAR(191) NULL,
    ADD COLUMN `referralLinkId` VARCHAR(191) NULL,
    ADD COLUMN `referredAt` DATETIME(3) NULL,
    ADD COLUMN `referralFirstPaidAt` DATETIME(3) NULL;

-- CreateTable
CREATE TABLE `Referrer` (
    `id` VARCHAR(191) NOT NULL,
    `name` VARCHAR(191) NOT NULL,
    `email` VARCHAR(191) NOT NULL,
    `code` VARCHAR(191) NOT NULL,
    `feePct` INTEGER NOT NULL DEFAULT 20,
    `status` ENUM('ACTIVE', 'DISABLED') NOT NULL DEFAULT 'ACTIVE',
    `note` TEXT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `Referrer_email_key`(`email`),
    UNIQUE INDEX `Referrer_code_key`(`code`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `ReferralLink` (
    `id` VARCHAR(191) NOT NULL,
    `referrerId` VARCHAR(191) NOT NULL,
    `code` VARCHAR(191) NOT NULL,
    `label` VARCHAR(80) NULL,
    `active` BOOLEAN NOT NULL DEFAULT true,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `ReferralLink_code_key`(`code`),
    INDEX `ReferralLink_referrerId_idx`(`referrerId`),
    INDEX `ReferralLink_active_idx`(`active`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `ReferralClick` (
    `id` VARCHAR(191) NOT NULL,
    `linkId` VARCHAR(191) NOT NULL,
    `ipHash` CHAR(64) NOT NULL,
    `userAgent` VARCHAR(300) NULL,
    `at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `ReferralClick_linkId_at_idx`(`linkId`, `at`),
    INDEX `ReferralClick_at_idx`(`at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `ReferralFee` (
    `id` VARCHAR(191) NOT NULL,
    `referrerId` VARCHAR(191) NOT NULL,
    `runId` VARCHAR(191) NOT NULL,
    `userId` VARCHAR(191) NOT NULL,
    `linkId` VARCHAR(191) NULL,
    `baseCents` INTEGER NOT NULL,
    `feeCents` INTEGER NOT NULL,
    `status` ENUM('PENDING', 'PAID', 'VOID') NOT NULL DEFAULT 'PENDING',
    `payoutId` VARCHAR(191) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `voidedAt` DATETIME(3) NULL,
    `note` TEXT NULL,

    UNIQUE INDEX `ReferralFee_runId_key`(`runId`),
    INDEX `ReferralFee_referrerId_status_idx`(`referrerId`, `status`),
    INDEX `ReferralFee_referrerId_createdAt_idx`(`referrerId`, `createdAt`),
    INDEX `ReferralFee_payoutId_idx`(`payoutId`),
    INDEX `ReferralFee_userId_idx`(`userId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `ReferralPayout` (
    `id` VARCHAR(191) NOT NULL,
    `referrerId` VARCHAR(191) NOT NULL,
    `amountCents` INTEGER NOT NULL,
    `method` VARCHAR(60) NOT NULL,
    `reference` VARCHAR(140) NOT NULL,
    `paidAt` DATETIME(3) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `note` TEXT NULL,

    INDEX `ReferralPayout_referrerId_paidAt_idx`(`referrerId`, `paidAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `User` ADD CONSTRAINT `User_referrerId_fkey` FOREIGN KEY (`referrerId`) REFERENCES `Referrer`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `User` ADD CONSTRAINT `User_referralLinkId_fkey` FOREIGN KEY (`referralLinkId`) REFERENCES `ReferralLink`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `ReferralLink` ADD CONSTRAINT `ReferralLink_referrerId_fkey` FOREIGN KEY (`referrerId`) REFERENCES `Referrer`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `ReferralClick` ADD CONSTRAINT `ReferralClick_linkId_fkey` FOREIGN KEY (`linkId`) REFERENCES `ReferralLink`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `ReferralFee` ADD CONSTRAINT `ReferralFee_referrerId_fkey` FOREIGN KEY (`referrerId`) REFERENCES `Referrer`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `ReferralFee` ADD CONSTRAINT `ReferralFee_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `User`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `ReferralFee` ADD CONSTRAINT `ReferralFee_linkId_fkey` FOREIGN KEY (`linkId`) REFERENCES `ReferralLink`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `ReferralFee` ADD CONSTRAINT `ReferralFee_payoutId_fkey` FOREIGN KEY (`payoutId`) REFERENCES `ReferralPayout`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `ReferralPayout` ADD CONSTRAINT `ReferralPayout_referrerId_fkey` FOREIGN KEY (`referrerId`) REFERENCES `Referrer`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- CreateIndex
CREATE INDEX `User_referrerId_idx` ON `User`(`referrerId`);

-- CreateIndex
CREATE INDEX `User_referralFirstPaidAt_idx` ON `User`(`referralFirstPaidAt`);
