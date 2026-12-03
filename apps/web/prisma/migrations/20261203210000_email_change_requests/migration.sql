-- Additive only: a change of the sign-in address of an account, staff-assisted (S3b).
-- EmailChangeRequest: one request to change the sign-in address. The customer asks while signed in
--   (the session proves the old mailbox) or staff with the Ops role log it (a link mailed to the old
--   address proves it); a link mailed to the new address proves the new one. Staff with the Ops role
--   apply it once both are proven: User.email and the Stripe Customer's address change together and
--   every session of the account ends. The tokens of the links are kept as SHA-256 hashes, until used.

-- CreateTable
CREATE TABLE `EmailChangeRequest` (
    `id` VARCHAR(191) NOT NULL,
    `userId` VARCHAR(191) NOT NULL,
    `oldEmail` VARCHAR(191) NOT NULL,
    `newEmail` VARCHAR(191) NOT NULL,
    `status` VARCHAR(191) NOT NULL DEFAULT 'pending',
    `source` VARCHAR(191) NOT NULL,
    `requestedBy` VARCHAR(191) NOT NULL,
    `note` TEXT NULL,
    `newTokenHash` VARCHAR(191) NULL,
    `newConfirmedAt` DATETIME(3) NULL,
    `oldTokenHash` VARCHAR(191) NULL,
    `oldProof` VARCHAR(191) NULL,
    `oldConfirmedAt` DATETIME(3) NULL,
    `linksExpireAt` DATETIME(3) NOT NULL,
    `expiresAt` DATETIME(3) NOT NULL,
    `decidedBy` VARCHAR(191) NULL,
    `decidedAt` DATETIME(3) NULL,
    `outcome` JSON NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `EmailChangeRequest_newTokenHash_key`(`newTokenHash`),
    UNIQUE INDEX `EmailChangeRequest_oldTokenHash_key`(`oldTokenHash`),
    INDEX `EmailChangeRequest_userId_status_idx`(`userId`, `status`),
    INDEX `EmailChangeRequest_status_createdAt_idx`(`status`, `createdAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `EmailChangeRequest` ADD CONSTRAINT `EmailChangeRequest_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `User`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
