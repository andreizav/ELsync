-- AlterEnum
ALTER TYPE "provider_type" ADD VALUE 'LM_STUDIO';

-- AlterTable
ALTER TABLE "ai_providers" ADD COLUMN "config" JSONB;
