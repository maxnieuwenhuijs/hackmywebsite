-- AlterTable
ALTER TABLE `AbuseFlag` ADD COLUMN `clearedAt` DATETIME(3) NULL,
    ADD COLUMN `clearedBy` VARCHAR(191) NULL,
    ADD COLUMN `createdBy` VARCHAR(191) NULL,
    ADD COLUMN `host` VARCHAR(191) NULL,
    ADD COLUMN `note` TEXT NULL,
    ADD COLUMN `ticketId` VARCHAR(191) NULL;

-- AlterTable
ALTER TABLE `CreditLot` ADD COLUMN `paymentId` VARCHAR(191) NULL;

-- AlterTable
ALTER TABLE `EmailOutbox` ADD COLUMN `dedupeKey` VARCHAR(191) NULL,
    ADD COLUMN `expiresAt` DATETIME(3) NULL,
    ADD COLUMN `lockedAt` DATETIME(3) NULL,
    ADD COLUMN `nextAttemptAt` DATETIME(3) NULL;

-- AlterTable
ALTER TABLE `Payment` ADD COLUMN `paymentIntentId` VARCHAR(191) NULL;

-- AlterTable
ALTER TABLE `Run` ADD COLUMN `attempts` INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN `stopActor` VARCHAR(191) NULL,
    ADD COLUMN `stopReason` TEXT NULL,
    ADD COLUMN `stopRequestedAt` DATETIME(3) NULL;

-- AlterTable
ALTER TABLE `User` ADD COLUMN `sessionsValidFrom` DATETIME(3) NULL;

-- AlterTable
ALTER TABLE `UserKey` ADD COLUMN `rotatedFrom` VARCHAR(191) NULL;

-- CreateTable
CREATE TABLE `OwnershipProof` (
    `id` VARCHAR(191) NOT NULL,
    `domainId` VARCHAR(191) NULL,
    `userId` VARCHAR(191) NULL,
    `accountEmail` VARCHAR(191) NOT NULL,
    `hostname` VARCHAR(191) NOT NULL,
    `method` VARCHAR(191) NOT NULL,
    `evidence` JSON NOT NULL,
    `evidenceHash` VARCHAR(191) NOT NULL,
    `scope` JSON NULL,
    `ip` VARCHAR(191) NULL,
    `userAgent` VARCHAR(191) NULL,
    `verifiedAt` DATETIME(3) NOT NULL,
    `validUntil` DATETIME(3) NOT NULL,
    `revokedAt` DATETIME(3) NULL,
    `revokedBy` VARCHAR(191) NULL,
    `revokedReason` TEXT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `OwnershipProof_hostname_verifiedAt_idx`(`hostname`, `verifiedAt`),
    INDEX `OwnershipProof_domainId_verifiedAt_idx`(`domainId`, `verifiedAt`),
    INDEX `OwnershipProof_userId_idx`(`userId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `RunAuthorization` (
    `id` VARCHAR(191) NOT NULL,
    `runId` VARCHAR(191) NOT NULL,
    `userId` VARCHAR(191) NULL,
    `accountEmail` VARCHAR(191) NOT NULL,
    `hostname` VARCHAR(191) NOT NULL,
    `url` TEXT NOT NULL,
    `tier` VARCHAR(191) NOT NULL,
    `mode` VARCHAR(191) NOT NULL,
    `aggressive` BOOLEAN NOT NULL DEFAULT false,
    `statementVersion` VARCHAR(191) NOT NULL,
    `statementHash` VARCHAR(191) NOT NULL,
    `statement` TEXT NOT NULL,
    `ownershipProofId` VARCHAR(191) NULL,
    `ownership` JSON NOT NULL,
    `ip` VARCHAR(191) NULL,
    `userAgent` VARCHAR(191) NULL,
    `acceptedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `recheckedAt` DATETIME(3) NULL,
    `recheck` JSON NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `RunAuthorization_runId_key`(`runId`),
    INDEX `RunAuthorization_hostname_acceptedAt_idx`(`hostname`, `acceptedAt`),
    INDEX `RunAuthorization_userId_idx`(`userId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `AbuseTicket` (
    `id` VARCHAR(191) NOT NULL,
    `reference` VARCHAR(191) NOT NULL,
    `status` VARCHAR(191) NOT NULL DEFAULT 'open',
    `receivedAt` DATETIME(3) NOT NULL,
    `channel` VARCHAR(191) NOT NULL,
    `sender` VARCHAR(191) NOT NULL,
    `senderDomain` VARCHAR(191) NULL,
    `providerNoticeId` VARCHAR(191) NULL,
    `deadlineAt` DATETIME(3) NULL,
    `sourceIp` VARCHAR(191) NULL,
    `target` VARCHAR(191) NULL,
    `occurredAt` DATETIME(3) NULL,
    `runId` VARCHAR(191) NULL,
    `userId` VARCHAR(191) NULL,
    `nature` VARCHAR(191) NOT NULL,
    `rawMessage` MEDIUMTEXT NULL,
    `firstResponseAt` DATETIME(3) NULL,
    `actionTaken` TEXT NULL,
    `runStoppedAt` DATETIME(3) NULL,
    `authorizationType` VARCHAR(191) NULL,
    `authorizationAt` DATETIME(3) NULL,
    `authorization` JSON NULL,
    `evidenceRef` TEXT NULL,
    `resolution` VARCHAR(191) NULL,
    `resolvedAt` DATETIME(3) NULL,
    `closedBy` VARCHAR(191) NULL,
    `providerConfirmed` BOOLEAN NOT NULL DEFAULT false,
    `notes` TEXT NULL,
    `createdBy` VARCHAR(191) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `AbuseTicket_reference_key`(`reference`),
    INDEX `AbuseTicket_status_deadlineAt_idx`(`status`, `deadlineAt`),
    INDEX `AbuseTicket_sourceIp_idx`(`sourceIp`),
    INDEX `AbuseTicket_runId_idx`(`runId`),
    INDEX `AbuseTicket_receivedAt_idx`(`receivedAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `EgressIpState` (
    `ip` VARCHAR(191) NOT NULL,
    `poolId` VARCHAR(191) NULL,
    `status` ENUM('ACTIVE', 'QUARANTINED', 'RESERVED', 'OFFLINE') NOT NULL DEFAULT 'ACTIVE',
    `reason` TEXT NULL,
    `ticketId` VARCHAR(191) NULL,
    `updatedBy` VARCHAR(191) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `EgressIpState_status_idx`(`status`),
    PRIMARY KEY (`ip`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `EmailSuppression` (
    `id` VARCHAR(191) NOT NULL,
    `email` VARCHAR(191) NOT NULL,
    `reason` VARCHAR(191) NOT NULL,
    `source` VARCHAR(191) NULL,
    `detail` JSON NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `EmailSuppression_email_key`(`email`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateIndex
CREATE INDEX `AbuseFlag_runId_status_idx` ON `AbuseFlag`(`runId`, `status`);

-- CreateIndex
CREATE INDEX `AbuseFlag_userId_status_idx` ON `AbuseFlag`(`userId`, `status`);

-- CreateIndex
CREATE INDEX `AbuseFlag_host_status_idx` ON `AbuseFlag`(`host`, `status`);

-- CreateIndex
CREATE INDEX `AuditLog_target_idx` ON `AuditLog`(`target`);

-- CreateIndex
CREATE INDEX `EgressAssignment_ip_assignedAt_idx` ON `EgressAssignment`(`ip`, `assignedAt`);

-- CreateIndex
CREATE INDEX `EmailOutbox_status_nextAttemptAt_idx` ON `EmailOutbox`(`status`, `nextAttemptAt`);

-- CreateIndex
CREATE INDEX `EmailOutbox_dedupeKey_idx` ON `EmailOutbox`(`dedupeKey`);

-- CreateIndex
CREATE UNIQUE INDEX `Payment_paymentIntentId_key` ON `Payment`(`paymentIntentId`);

-- CreateIndex
CREATE INDEX `Run_egressIp_idx` ON `Run`(`egressIp`);

-- CreateIndex
CREATE UNIQUE INDEX `Worker_tokenHash_key` ON `Worker`(`tokenHash`);

-- AddForeignKey
ALTER TABLE `RunAuthorization` ADD CONSTRAINT `RunAuthorization_ownershipProofId_fkey` FOREIGN KEY (`ownershipProofId`) REFERENCES `OwnershipProof`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

