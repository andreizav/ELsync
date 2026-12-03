-- V3-19: agent_instructions — namespace и сценарий узла (аддитивно).
ALTER TABLE "agent_instructions" ADD COLUMN "namespace" TEXT NOT NULL DEFAULT 'default';
ALTER TABLE "agent_instructions" ADD COLUMN "workflow_id" TEXT;

CREATE INDEX "agent_instructions_tenant_id_namespace_idx" ON "agent_instructions"("tenant_id", "namespace");
