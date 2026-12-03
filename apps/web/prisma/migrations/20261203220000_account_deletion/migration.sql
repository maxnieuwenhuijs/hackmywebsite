-- Additive only: the deletion of an account, staff-assisted, with a retention policy (S3a, D4, D11).
-- User.status: ACTIVE, DELETE_REQUESTED (a deletion is scheduled, the customer can cancel it while
--   signed in) or DELETED (the row stays without personal data, because kept records point at it).
--   User.deletedAt: when the deletion was completed.
-- legalBasis and retainUntil on what a deletion keeps: "tax_law" for 7 years on ledger rows, payments,
--   refunds, invoices and credit notes; "security" for 2 years on ownership proofs and run authorizations.
-- RunAuthorization.runRecord: what the abuse desk needs of a run that was deleted with its account (its
--   window, source address and scanner user agent).
-- AccountDeletion: one deletion request, its cooling-off period, the staff checks, the decision about
--   unused credit and what the completion did.

-- AlterTable
ALTER TABLE `User` ADD COLUMN `deletedAt` DATETIME(3) NULL,
    ADD COLUMN `status` ENUM('ACTIVE', 'DELETE_REQUESTED', 'DELETED') NOT NULL DEFAULT 'ACTIVE';

-- AlterTable
ALTER TABLE `LedgerEntry` ADD COLUMN `legalBasis` VARCHAR(191) NULL,
    ADD COLUMN `retainUntil` DATETIME(3) NULL;

-- AlterTable
ALTER TABLE `Payment` ADD COLUMN `legalBasis` VARCHAR(191) NULL,
    ADD COLUMN `retainUntil` DATETIME(3) NULL;

-- AlterTable
ALTER TABLE `Refund` ADD COLUMN `legalBasis` VARCHAR(191) NULL,
    ADD COLUMN `retainUntil` DATETIME(3) NULL;

-- AlterTable
ALTER TABLE `OwnershipProof` ADD COLUMN `legalBasis` VARCHAR(191) NULL,
    ADD COLUMN `retainUntil` DATETIME(3) NULL;

-- AlterTable
ALTER TABLE `RunAuthorization` ADD COLUMN `legalBasis` VARCHAR(191) NULL,
    ADD COLUMN `retainUntil` DATETIME(3) NULL,
    ADD COLUMN `runRecord` JSON NULL;

-- AlterTable
ALTER TABLE `Invoice` ADD COLUMN `legalBasis` VARCHAR(191) NULL,
    ADD COLUMN `retainUntil` DATETIME(3) NULL;

-- AlterTable
ALTER TABLE `CreditNote` ADD COLUMN `legalBasis` VARCHAR(191) NULL,
    ADD COLUMN `retainUntil` DATETIME(3) NULL;

-- CreateTable
CREATE TABLE `AccountDeletion` (
    `id` VARCHAR(191) NOT NULL,
    `userId` VARCHAR(191) NOT NULL,
    `status` VARCHAR(191) NOT NULL DEFAULT 'requested',
    `source` VARCHAR(191) NOT NULL,
    `requestedBy` VARCHAR(191) NOT NULL,
    `note` TEXT NULL,
    `requestedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `scheduledFor` DATETIME(3) NOT NULL,
    `exportedAt` DATETIME(3) NULL,
    `verifiedBy` VARCHAR(191) NULL,
    `verifiedAt` DATETIME(3) NULL,
    `mailboxCheck` VARCHAR(191) NULL,
    `checks` JSON NULL,
    `decision` VARCHAR(191) NULL,
    `ruleDecision` VARCHAR(191) NULL,
    `decisionReason` TEXT NULL,
    `refundableCents` INTEGER NULL,
    `override` BOOLEAN NOT NULL DEFAULT false,
    `decidedBy` VARCHAR(191) NULL,
    `decidedAt` DATETIME(3) NULL,
    `approvalIds` JSON NULL,
    `cancelledBy` VARCHAR(191) NULL,
    `cancelledAt` DATETIME(3) NULL,
    `completedAt` DATETIME(3) NULL,
    `outcome` JSON NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `AccountDeletion_userId_status_idx`(`userId`, `status`),
    INDEX `AccountDeletion_status_scheduledFor_idx`(`status`, `scheduledFor`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `AccountDeletion` ADD CONSTRAINT `AccountDeletion_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `User`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
