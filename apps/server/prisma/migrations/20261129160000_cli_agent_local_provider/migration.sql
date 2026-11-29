-- CLI-агент поверх локального LM Studio / Ollama (authMode = 'local_provider'). Аддитивно.

-- AlterTable
ALTER TABLE "cli_agents" ADD COLUMN "local_model_id" TEXT,
ADD COLUMN "local_provider_id" TEXT;

-- CreateIndex
CREATE INDEX "cli_agents_local_provider_id_idx" ON "cli_agents"("local_provider_id");

-- AddForeignKey
ALTER TABLE "cli_agents" ADD CONSTRAINT "cli_agents_local_provider_id_fkey" FOREIGN KEY ("local_provider_id") REFERENCES "ai_providers"("id") ON DELETE SET NULL ON UPDATE CASCADE;
