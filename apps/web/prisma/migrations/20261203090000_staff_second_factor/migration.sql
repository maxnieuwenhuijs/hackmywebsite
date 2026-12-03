-- Additive only: two new tables for the mandatory second factor of staff (S3c).
-- StaffTwoFactor: one row per staff account that set up an authenticator app. The key is
--   encrypted (AES-256-GCM, key derived from AUTH_SECRET); lastUsedStep makes a code work once;
--   failedAttempts and lockedUntil hold the 15-minute lock after five wrong codes.
-- StaffRecoveryCode: the ten single-use recovery codes, as keyed hashes only.

-- CreateTable
CREATE TABLE `StaffTwoFactor` (
    `userId` VARCHAR(191) NOT NULL,
    `secret` TEXT NOT NULL,
    `lastUsedStep` INTEGER NULL,
    `lastUsedAt` DATETIME(3) NULL,
    `failedAttempts` INTEGER NOT NULL DEFAULT 0,
    `lockedUntil` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    PRIMARY KEY (`userId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `StaffRecoveryCode` (
    `id` VARCHAR(191) NOT NULL,
    `userId` VARCHAR(191) NOT NULL,
    `codeHash` VARCHAR(191) NOT NULL,
    `usedAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `StaffRecoveryCode_userId_usedAt_idx`(`userId`, `usedAt`),
    UNIQUE INDEX `StaffRecoveryCode_userId_codeHash_key`(`userId`, `codeHash`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `StaffTwoFactor` ADD CONSTRAINT `StaffTwoFactor_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `User`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `StaffRecoveryCode` ADD CONSTRAINT `StaffRecoveryCode_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `User`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
