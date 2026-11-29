-- CreateEnum
CREATE TYPE "chat_scope_type" AS ENUM ('PROJECT', 'ROUTINE', 'ELEMENT');

-- CreateEnum
CREATE TYPE "outbox_status" AS ENUM ('QUEUED', 'COMPLETED', 'FAILED');

-- CreateEnum
CREATE TYPE "agent_instruction_status" AS ENUM ('QUEUED', 'RUNNING', 'DEMO_READY', 'PUBLISHED', 'FAILED');

-- CreateEnum
CREATE TYPE "token_budget_scope" AS ENUM ('job', 'session', 'daily');

-- CreateEnum
CREATE TYPE "budget_limit_action" AS ENUM ('pause', 'switch_to_local');

-- AlterTable
ALTER TABLE "routines" ADD COLUMN     "enabled" BOOLEAN NOT NULL DEFAULT true;

-- AlterTable
ALTER TABLE "token_usage" ADD COLUMN     "agent_instruction_id" TEXT,
ADD COLUMN     "tier" INTEGER;

-- AlterTable
ALTER TABLE "mcp_access_tokens" ADD COLUMN     "namespace" TEXT,
ADD COLUMN     "scopes" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- AlterTable
ALTER TABLE "chat_threads" ADD COLUMN     "delegation_policy" JSONB,
ADD COLUMN     "rolling_summary" TEXT,
ADD COLUMN     "scope_id" TEXT,
ADD COLUMN     "scope_type" "chat_scope_type" NOT NULL DEFAULT 'PROJECT';

-- AlterTable
ALTER TABLE "chat_messages" ADD COLUMN     "input_tokens" INTEGER,
ADD COLUMN     "model_used" TEXT,
ADD COLUMN     "output_tokens" INTEGER,
ADD COLUMN     "status" "outbox_status" NOT NULL DEFAULT 'COMPLETED';

-- CreateTable
CREATE TABLE "agent_instructions" (
    "id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "chat_session_id" TEXT,
    "source_message_id" TEXT,
    "scope_type" "chat_scope_type" NOT NULL,
    "scope_id" TEXT,
    "prompt_text" TEXT NOT NULL,
    "target_orchestrator" TEXT NOT NULL,
    "status" "agent_instruction_status" NOT NULL DEFAULT 'QUEUED',
    "git_branch" TEXT,
    "worktree_path" TEXT,
    "preview_url" TEXT,
    "subagent_runs_json" JSONB,
    "log_file_uri" TEXT,
    "test_summary_json" JSONB,
    "result_summary" TEXT,
    "agent_job_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finished_at" TIMESTAMP(3),

    CONSTRAINT "agent_instructions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "token_budgets" (
    "id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "scope" "token_budget_scope" NOT NULL,
    "scope_id" TEXT,
    "max_tokens" INTEGER,
    "max_cost_usd" DECIMAL(65,30),
    "warn_ratio" DOUBLE PRECISION NOT NULL DEFAULT 0.8,
    "on_limit_action" "budget_limit_action" NOT NULL DEFAULT 'pause',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "token_budgets_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "agent_instructions_tenant_id_created_at_idx" ON "agent_instructions"("tenant_id", "created_at");

-- CreateIndex
CREATE INDEX "agent_instructions_tenant_id_scope_type_scope_id_idx" ON "agent_instructions"("tenant_id", "scope_type", "scope_id");

-- CreateIndex
CREATE INDEX "agent_instructions_chat_session_id_idx" ON "agent_instructions"("chat_session_id");

-- CreateIndex
CREATE INDEX "agent_instructions_agent_job_id_idx" ON "agent_instructions"("agent_job_id");

-- CreateIndex
CREATE INDEX "token_budgets_tenant_id_scope_scope_id_idx" ON "token_budgets"("tenant_id", "scope", "scope_id");

-- CreateIndex
CREATE INDEX "token_usage_agent_instruction_id_idx" ON "token_usage"("agent_instruction_id");

-- CreateIndex
CREATE INDEX "chat_threads_tenant_id_scope_type_scope_id_idx" ON "chat_threads"("tenant_id", "scope_type", "scope_id");

-- AddForeignKey
ALTER TABLE "token_usage" ADD CONSTRAINT "token_usage_agent_instruction_id_fkey" FOREIGN KEY ("agent_instruction_id") REFERENCES "agent_instructions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_instructions" ADD CONSTRAINT "agent_instructions_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_instructions" ADD CONSTRAINT "agent_instructions_chat_session_id_fkey" FOREIGN KEY ("chat_session_id") REFERENCES "chat_threads"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_instructions" ADD CONSTRAINT "agent_instructions_agent_job_id_fkey" FOREIGN KEY ("agent_job_id") REFERENCES "agent_jobs"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "token_budgets" ADD CONSTRAINT "token_budgets_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

