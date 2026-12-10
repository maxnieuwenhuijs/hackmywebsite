-- Sign-in, owner decisions of 10 December 2026: sessions that end without activity (src/lib/session-core.ts)
-- and a 6-digit code in the sign-in mail, next to its link (src/lib/sign-in-code.ts).

-- AlterTable: when a session was last used. Until now nothing wrote to this table.
ALTER TABLE `Session` ADD COLUMN `lastSeenAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3);

-- CreateIndex
CREATE INDEX `Session_expires_idx` ON `Session`(`expires`);

-- CreateTable
CREATE TABLE `SignInCode` (
    `id` VARCHAR(191) NOT NULL,
    `email` VARCHAR(191) NOT NULL,
    `browserHash` CHAR(64) NOT NULL,
    `codeHash` CHAR(64) NULL,
    `tokenHash` VARCHAR(191) NULL,
    `expiresAt` DATETIME(3) NOT NULL,
    `wrongTries` INTEGER NOT NULL DEFAULT 0,
    `lockedUntil` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `SignInCode_expiresAt_idx`(`expiresAt`),
    UNIQUE INDEX `SignInCode_email_browserHash_key`(`email`, `browserHash`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
