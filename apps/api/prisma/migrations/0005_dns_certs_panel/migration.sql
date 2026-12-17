-- AlterTable
ALTER TABLE "Domain" ADD COLUMN     "aliases" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "isPanel" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "Certificate" ADD COLUMN     "method" TEXT NOT NULL DEFAULT 'http-01';

