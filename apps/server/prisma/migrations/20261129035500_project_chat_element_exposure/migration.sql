-- T03: Чат проекта (ChatThread/ChatMessage, §3.7) и вызов манипуляторов вне графа
-- (ElementDefinition.inputSchema/outputSchema/exposure, §3.2.1). Только аддитивные изменения.

-- CreateEnum
CREATE TYPE "chat_mode" AS ENUM ('CHAT_ONLY', 'FILE_WRITE');

-- CreateEnum
CREATE TYPE "chat_role" AS ENUM ('user', 'assistant', 'system');

-- AlterEnum
ALTER TYPE "worktree_kind" ADD VALUE 'CHAT';

-- AlterTable
ALTER TABLE "element_definitions" ADD COLUMN     "expose_api" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "expose_mcp" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "input_schema" JSONB,
ADD COLUMN     "output_schema" JSONB;

-- CreateTable
CREATE TABLE "chat_threads" (
    "id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "mode" "chat_mode" NOT NULL DEFAULT 'CHAT_ONLY',
    "target" JSONB NOT NULL,
    "routine_id" TEXT,
    "folder_id" TEXT,
    "worktree_job_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "chat_threads_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "chat_messages" (
    "id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "thread_id" TEXT NOT NULL,
    "role" "chat_role" NOT NULL,
    "content" TEXT NOT NULL,
    "draft_prompt" JSONB,
    "file_diff" JSONB,
    "token_usage_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "chat_messages_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "chat_threads_tenant_id_updated_at_idx" ON "chat_threads"("tenant_id", "updated_at");

-- CreateIndex
CREATE INDEX "chat_threads_routine_id_idx" ON "chat_threads"("routine_id");

-- CreateIndex
CREATE INDEX "chat_threads_folder_id_idx" ON "chat_threads"("folder_id");

-- CreateIndex
CREATE INDEX "chat_threads_worktree_job_id_idx" ON "chat_threads"("worktree_job_id");

-- CreateIndex
CREATE INDEX "chat_messages_tenant_id_idx" ON "chat_messages"("tenant_id");

-- CreateIndex
CREATE INDEX "chat_messages_thread_id_created_at_idx" ON "chat_messages"("thread_id", "created_at");

-- CreateIndex
CREATE INDEX "chat_messages_token_usage_id_idx" ON "chat_messages"("token_usage_id");

-- AddForeignKey
ALTER TABLE "chat_threads" ADD CONSTRAINT "chat_threads_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "chat_threads" ADD CONSTRAINT "chat_threads_routine_id_fkey" FOREIGN KEY ("routine_id") REFERENCES "routines"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "chat_threads" ADD CONSTRAINT "chat_threads_folder_id_fkey" FOREIGN KEY ("folder_id") REFERENCES "folders"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "chat_threads" ADD CONSTRAINT "chat_threads_worktree_job_id_fkey" FOREIGN KEY ("worktree_job_id") REFERENCES "agent_jobs"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "chat_messages" ADD CONSTRAINT "chat_messages_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "chat_messages" ADD CONSTRAINT "chat_messages_thread_id_fkey" FOREIGN KEY ("thread_id") REFERENCES "chat_threads"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "chat_messages" ADD CONSTRAINT "chat_messages_token_usage_id_fkey" FOREIGN KEY ("token_usage_id") REFERENCES "token_usage"("id") ON DELETE SET NULL ON UPDATE CASCADE;

