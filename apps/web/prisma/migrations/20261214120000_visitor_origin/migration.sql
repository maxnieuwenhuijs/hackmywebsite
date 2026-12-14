-- Where visitors come from (owner request of 14 December 2026, src/lib/visit-log.ts and src/lib/signup-origin.ts).
-- VisitDay counts landings per day and per origin, without a visitor, an address or a cookie. SignupOrigin keeps
-- the origin a browser showed when a sign-in mail was asked for, under a keyed hash of the address, until the
-- first sign-in. UserOrigin is where a new account came from.

-- CreateTable
CREATE TABLE `VisitDay` (
    `id` VARCHAR(191) NOT NULL,
    `day` DATE NOT NULL,
    `keyHash` CHAR(64) NOT NULL,
    `channel` VARCHAR(24) NOT NULL,
    `source` VARCHAR(64) NOT NULL,
    `medium` VARCHAR(32) NOT NULL,
    `campaign` VARCHAR(96) NOT NULL,
    `term` VARCHAR(96) NOT NULL,
    `landing` VARCHAR(128) NOT NULL,
    `visits` INTEGER NOT NULL DEFAULT 0,

    INDEX `VisitDay_day_channel_idx`(`day`, `channel`),
    UNIQUE INDEX `VisitDay_day_keyHash_key`(`day`, `keyHash`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `SignupOrigin` (
    `emailHash` CHAR(64) NOT NULL,
    `channel` VARCHAR(24) NOT NULL,
    `source` VARCHAR(64) NOT NULL,
    `medium` VARCHAR(32) NOT NULL,
    `campaign` VARCHAR(96) NOT NULL,
    `term` VARCHAR(96) NOT NULL,
    `landing` VARCHAR(128) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `SignupOrigin_createdAt_idx`(`createdAt`),
    PRIMARY KEY (`emailHash`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `UserOrigin` (
    `userId` VARCHAR(191) NOT NULL,
    `channel` VARCHAR(24) NOT NULL,
    `source` VARCHAR(64) NOT NULL,
    `medium` VARCHAR(32) NOT NULL,
    `campaign` VARCHAR(96) NOT NULL,
    `term` VARCHAR(96) NOT NULL,
    `landing` VARCHAR(128) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `UserOrigin_channel_createdAt_idx`(`channel`, `createdAt`),
    INDEX `UserOrigin_createdAt_idx`(`createdAt`),
    PRIMARY KEY (`userId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `UserOrigin` ADD CONSTRAINT `UserOrigin_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `User`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
