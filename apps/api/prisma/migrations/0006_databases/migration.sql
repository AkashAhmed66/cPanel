-- CreateTable
CREATE TABLE "DbInstance" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "engine" TEXT NOT NULL,
    "version" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'creating',
    "containerName" TEXT NOT NULL,
    "networkName" TEXT NOT NULL,
    "volumeName" TEXT NOT NULL,
    "rootUser" TEXT NOT NULL,
    "rootPasswordEnc" TEXT NOT NULL,
    "database" TEXT,
    "memoryMb" INTEGER NOT NULL,
    "cpus" DOUBLE PRECISION,
    "externalEnabled" BOOLEAN NOT NULL DEFAULT false,
    "externalPort" INTEGER,
    "lastError" TEXT,
    "log" TEXT NOT NULL DEFAULT '',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DbInstance_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DbUser" (
    "id" TEXT NOT NULL,
    "instanceId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "passwordEnc" TEXT NOT NULL,
    "privilege" TEXT NOT NULL,
    "database" TEXT NOT NULL,
    "appId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DbUser_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DbBackup" (
    "id" TEXT NOT NULL,
    "instanceId" TEXT NOT NULL,
    "file" TEXT,
    "kind" TEXT,
    "sizeBytes" BIGINT,
    "status" TEXT NOT NULL DEFAULT 'running',
    "error" TEXT,
    "note" TEXT NOT NULL DEFAULT '',
    "actorId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DbBackup_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DbLink" (
    "id" TEXT NOT NULL,
    "instanceId" TEXT NOT NULL,
    "appId" TEXT NOT NULL,
    "envName" TEXT NOT NULL,
    "userName" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DbLink_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "DbInstance_slug_key" ON "DbInstance"("slug");

-- CreateIndex
CREATE UNIQUE INDEX "DbUser_instanceId_name_key" ON "DbUser"("instanceId", "name");

-- CreateIndex
CREATE INDEX "DbBackup_instanceId_createdAt_idx" ON "DbBackup"("instanceId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "DbLink_instanceId_appId_key" ON "DbLink"("instanceId", "appId");

-- AddForeignKey
ALTER TABLE "DbUser" ADD CONSTRAINT "DbUser_instanceId_fkey" FOREIGN KEY ("instanceId") REFERENCES "DbInstance"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DbBackup" ADD CONSTRAINT "DbBackup_instanceId_fkey" FOREIGN KEY ("instanceId") REFERENCES "DbInstance"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DbLink" ADD CONSTRAINT "DbLink_instanceId_fkey" FOREIGN KEY ("instanceId") REFERENCES "DbInstance"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DbLink" ADD CONSTRAINT "DbLink_appId_fkey" FOREIGN KEY ("appId") REFERENCES "Application"("id") ON DELETE CASCADE ON UPDATE CASCADE;

