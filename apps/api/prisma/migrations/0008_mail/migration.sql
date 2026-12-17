-- AlterTable
ALTER TABLE "Domain" ADD COLUMN     "isWebmail" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "MailServer" (
    "id" TEXT NOT NULL DEFAULT 'main',
    "status" TEXT NOT NULL DEFAULT 'installing',
    "version" TEXT NOT NULL,
    "hostname" TEXT NOT NULL,
    "containerName" TEXT NOT NULL,
    "volumeEtc" TEXT NOT NULL,
    "volumeData" TEXT NOT NULL,
    "adminUser" TEXT,
    "adminSecretEnc" TEXT,
    "bootstrapSecretEnc" TEXT NOT NULL,
    "webmailEnabled" BOOLEAN NOT NULL DEFAULT false,
    "webmailContainer" TEXT,
    "lastError" TEXT,
    "log" TEXT NOT NULL DEFAULT '',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MailServer_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MailDomain" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "providerId" TEXT NOT NULL,
    "dnsPublished" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MailDomain_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "MailDomain_name_key" ON "MailDomain"("name");
