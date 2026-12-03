-- Additive only: staff levels and the second approver for money actions (S3d).
-- User.role gains OPS and SUPPORT next to ADMIN and USER. The role still follows the staff lists
--   (ADMIN_EMAILS, OPS_EMAILS, SUPPORT_EMAILS) on every request; the stored value is corrected to match.
-- MoneyApproval: a refund, a manual adjustment or a clean-result credit above $100 that waits for a
--   second person with the Admin role. Nothing moves until it is approved.

-- AlterTable
ALTER TABLE `User` MODIFY `role` ENUM('USER', 'ADMIN', 'OPS', 'SUPPORT') NOT NULL DEFAULT 'USER';

-- CreateTable
CREATE TABLE `MoneyApproval` (
    `id` VARCHAR(191) NOT NULL,
    `kind` VARCHAR(191) NOT NULL,
    `status` VARCHAR(191) NOT NULL DEFAULT 'pending',
    `userId` VARCHAR(191) NOT NULL,
    `amountCents` INTEGER NOT NULL,
    `paymentId` VARCHAR(191) NULL,
    `refundId` VARCHAR(191) NULL,
    `reason` TEXT NOT NULL,
    `requestedBy` VARCHAR(191) NOT NULL,
    `requestedById` VARCHAR(191) NULL,
    `requestedRole` VARCHAR(191) NOT NULL,
    `decidedBy` VARCHAR(191) NULL,
    `decidedById` VARCHAR(191) NULL,
    `decidedAt` DATETIME(3) NULL,
    `note` TEXT NULL,
    `outcome` JSON NULL,
    `expiresAt` DATETIME(3) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `MoneyApproval_status_createdAt_idx`(`status`, `createdAt`),
    INDEX `MoneyApproval_userId_status_idx`(`userId`, `status`),
    INDEX `MoneyApproval_refundId_idx`(`refundId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `MoneyApproval` ADD CONSTRAINT `MoneyApproval_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `User`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
