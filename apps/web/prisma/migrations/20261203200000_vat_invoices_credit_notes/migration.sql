-- Additive only: VAT, invoices and credit notes through Stripe (S3f).
-- User.stripeCustomerId: the one Stripe Customer of an account, created with the first card top-up and
--   reused, so the billing name, address and VAT number entered in Checkout stay with the account.
-- Refund.cardCents: what went back to the card, VAT included, when that differs from what left the
--   wallet (a refund of a top-up with an invoice is a Stripe credit note).
-- Invoice: the Stripe invoice of a paid top-up as it was issued: number, amounts, links, PDF hash.
-- CreditNote: a Stripe credit note on such an invoice, for a refund to the card.
-- Stripe numbers, renders and keeps both documents; the portal never changes a recorded one.

-- AlterTable
ALTER TABLE `User` ADD COLUMN `stripeCustomerId` VARCHAR(191) NULL;

-- AlterTable
ALTER TABLE `Refund` ADD COLUMN `cardCents` INTEGER NULL;

-- CreateTable
CREATE TABLE `Invoice` (
    `id` VARCHAR(191) NOT NULL,
    `stripeInvoiceId` VARCHAR(191) NOT NULL,
    `paymentId` VARCHAR(191) NOT NULL,
    `userId` VARCHAR(191) NOT NULL,
    `stripeCustomerId` VARCHAR(191) NULL,
    `number` VARCHAR(191) NOT NULL,
    `status` VARCHAR(191) NOT NULL,
    `currency` VARCHAR(191) NOT NULL,
    `subtotalCents` INTEGER NOT NULL,
    `taxCents` INTEGER NOT NULL,
    `totalCents` INTEGER NOT NULL,
    `taxTreatment` VARCHAR(191) NOT NULL,
    `customerName` VARCHAR(191) NULL,
    `customerCountry` VARCHAR(191) NULL,
    `customerTaxId` VARCHAR(191) NULL,
    `lineItemId` VARCHAR(191) NULL,
    `hostedUrl` TEXT NULL,
    `pdfUrl` TEXT NULL,
    `pdfSha256` VARCHAR(191) NULL,
    `pdfBytes` INTEGER NULL,
    `pdfHashedAt` DATETIME(3) NULL,
    `issuedAt` DATETIME(3) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `Invoice_stripeInvoiceId_key`(`stripeInvoiceId`),
    UNIQUE INDEX `Invoice_paymentId_key`(`paymentId`),
    INDEX `Invoice_userId_issuedAt_idx`(`userId`, `issuedAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `CreditNote` (
    `id` VARCHAR(191) NOT NULL,
    `stripeCreditNoteId` VARCHAR(191) NOT NULL,
    `invoiceId` VARCHAR(191) NOT NULL,
    `paymentId` VARCHAR(191) NOT NULL,
    `userId` VARCHAR(191) NOT NULL,
    `refundId` VARCHAR(191) NULL,
    `number` VARCHAR(191) NOT NULL,
    `status` VARCHAR(191) NOT NULL,
    `currency` VARCHAR(191) NOT NULL,
    `subtotalCents` INTEGER NOT NULL,
    `taxCents` INTEGER NOT NULL,
    `totalCents` INTEGER NOT NULL,
    `refundCents` INTEGER NOT NULL,
    `stripeRefundId` VARCHAR(191) NULL,
    `pdfUrl` TEXT NULL,
    `pdfSha256` VARCHAR(191) NULL,
    `pdfBytes` INTEGER NULL,
    `pdfHashedAt` DATETIME(3) NULL,
    `issuedAt` DATETIME(3) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `CreditNote_stripeCreditNoteId_key`(`stripeCreditNoteId`),
    UNIQUE INDEX `CreditNote_refundId_key`(`refundId`),
    INDEX `CreditNote_invoiceId_idx`(`invoiceId`),
    INDEX `CreditNote_stripeRefundId_idx`(`stripeRefundId`),
    INDEX `CreditNote_userId_issuedAt_idx`(`userId`, `issuedAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateIndex
CREATE UNIQUE INDEX `User_stripeCustomerId_key` ON `User`(`stripeCustomerId`);

-- AddForeignKey
ALTER TABLE `CreditNote` ADD CONSTRAINT `CreditNote_invoiceId_fkey` FOREIGN KEY (`invoiceId`) REFERENCES `Invoice`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
