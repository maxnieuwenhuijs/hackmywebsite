-- Multi-language phase 1b: the language of each account (mail and the sealed report are written in it),
-- and notifications stored as a message key plus values so they render in the reader's language.

-- AlterTable
ALTER TABLE `User` ADD COLUMN `locale` VARCHAR(8) NULL;

-- AlterTable
ALTER TABLE `Notification` ADD COLUMN `messageKey` VARCHAR(120) NULL,
    ADD COLUMN `messageParams` JSON NULL;
