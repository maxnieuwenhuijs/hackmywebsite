-- Fixed packages in euros (the owner's decision of 3 December 2026, src/lib/packages.ts).
-- Wallet.currency: every amount is in euro cents. There is no real money in the databases yet (pre-launch), so
--   existing wallets are moved to EUR as they are: their cents are not converted.
-- TestOrder: a test bought with a Checkout of its own. It keeps the package, the target and the authorization
--   the customer gave until the payment is in; then the run is queued from that payment, exactly once (runId is
--   unique). paymentId is the Payment of the checkout, domainId a plain reference that is checked again when
--   the run is queued.

-- AlterTable
ALTER TABLE `Wallet` MODIFY `currency` VARCHAR(191) NOT NULL DEFAULT 'EUR';

-- Existing wallets, without conversion.
UPDATE `Wallet` SET `currency` = 'EUR' WHERE `currency` <> 'EUR';

-- CreateTable
CREATE TABLE `TestOrder` (
    `id` VARCHAR(191) NOT NULL,
    `userId` VARCHAR(191) NOT NULL,
    `domainId` VARCHAR(191) NOT NULL,
    `host` VARCHAR(191) NOT NULL,
    `tier` ENUM('RECON', 'PENTEST', 'DEEP') NOT NULL,
    `priceCents` INTEGER NOT NULL,
    `paymentId` VARCHAR(191) NOT NULL,
    `status` VARCHAR(191) NOT NULL DEFAULT 'pending',
    `runId` VARCHAR(191) NULL,
    `failReason` VARCHAR(191) NULL,
    `authorization` JSON NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `TestOrder_paymentId_key`(`paymentId`),
    UNIQUE INDEX `TestOrder_runId_key`(`runId`),
    INDEX `TestOrder_userId_createdAt_idx`(`userId`, `createdAt`),
    INDEX `TestOrder_status_createdAt_idx`(`status`, `createdAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `TestOrder` ADD CONSTRAINT `TestOrder_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `User`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
