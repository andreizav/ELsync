-- V3-05 — v3_domain_rename (docs/spec.md §8.1–8.2). ТОЛЬКО DDL: tenant_id не меняется (см. §8.3,
-- `pnpm --filter server tenant:migrate-owner`). ALTER TABLE … RENAME не переименовывает PK/FK/индексы —
-- они переименованы явно под соглашение Prisma, чтобы `prisma migrate diff --exit-code` давал 0.

-- ── Enum ──
ALTER TYPE "element_kind" RENAME TO "node_kind";
ALTER TYPE "node_kind" RENAME VALUE 'SOURCE' TO 'TRIGGER';
ALTER TYPE "node_kind" RENAME VALUE 'MANIPULATOR' TO 'ACTION';
ALTER TYPE "node_kind" RENAME VALUE 'RECEIVER' TO 'DESTINATION';
ALTER TYPE "element_origin" RENAME TO "node_origin";
ALTER TYPE "worktree_kind" RENAME VALUE 'ROUTINE' TO 'WORKFLOW';
ALTER TYPE "worktree_kind" RENAME VALUE 'ELEMENT' TO 'NODE';
ALTER TYPE "chat_scope_type" RENAME VALUE 'ROUTINE' TO 'WORKFLOW';
ALTER TYPE "chat_scope_type" RENAME VALUE 'ELEMENT' TO 'NODE';
ALTER TYPE "mcp_token_kind" RENAME VALUE 'ELEMENT' TO 'NODE';
ALTER TYPE "trigger_type" RENAME VALUE 'CRON' TO 'SCHEDULE';
ALTER TYPE "trigger_type" ADD VALUE 'WEBHOOK' AFTER 'DRIVE_CHANGES';
ALTER TYPE "trigger_type" ADD VALUE 'CHAT_COMMAND' AFTER 'WEBHOOK';
CREATE TYPE "node_visibility" AS ENUM ('private', 'marketplace');

-- ── Таблицы ──
ALTER TABLE "routines" RENAME TO "workflows";
ALTER TABLE "routine_versions" RENAME TO "workflow_versions";
ALTER TABLE "element_definitions" RENAME TO "node_definitions";
ALTER TABLE "element_states" RENAME TO "node_states";
ALTER TABLE "payload_snapshots" RENAME TO "execution_snapshots";
ALTER TABLE "triggers" RENAME TO "trigger_states";
ALTER TABLE "runs" RENAME TO "workflow_runs";
ALTER TABLE "run_items" RENAME TO "workflow_run_items";
ALTER TABLE "run_steps" RENAME TO "workflow_run_steps";

-- ── Колонки ──
ALTER TABLE "workflow_versions" RENAME COLUMN "routine_id" TO "workflow_id";
ALTER TABLE "node_instances" RENAME COLUMN "routine_id" TO "workflow_id";
ALTER TABLE "node_instances" RENAME COLUMN "routine_version_id" TO "workflow_version_id";
ALTER TABLE "node_instances" RENAME COLUMN "element_definition_id" TO "node_definition_id";
ALTER TABLE "edges" RENAME COLUMN "routine_version_id" TO "workflow_version_id";
ALTER TABLE "trigger_states" RENAME COLUMN "routine_id" TO "workflow_id";
ALTER TABLE "trigger_states" RENAME COLUMN "routine_version_id" TO "workflow_version_id";
ALTER TABLE "node_states" RENAME COLUMN "routine_id" TO "workflow_id";
ALTER TABLE "workflow_runs" RENAME COLUMN "routine_id" TO "workflow_id";
ALTER TABLE "workflow_runs" RENAME COLUMN "routine_version_id" TO "workflow_version_id";
ALTER TABLE "workflow_run_items" RENAME COLUMN "run_id" TO "workflow_run_id";
ALTER TABLE "workflow_run_steps" RENAME COLUMN "run_id" TO "workflow_run_id";
ALTER TABLE "execution_snapshots" RENAME COLUMN "run_id" TO "workflow_run_id";
ALTER TABLE "dedup_entries" RENAME COLUMN "run_id" TO "workflow_run_id";
ALTER TABLE "alerts" RENAME COLUMN "run_id" TO "workflow_run_id";
ALTER TABLE "alerts" RENAME COLUMN "routine_id" TO "workflow_id";
ALTER TABLE "token_usage" RENAME COLUMN "routine_id" TO "workflow_id";
ALTER TABLE "token_usage" RENAME COLUMN "run_id" TO "workflow_run_id";
ALTER TABLE "worktrees" RENAME COLUMN "routine_id" TO "workflow_id";
ALTER TABLE "worktrees" RENAME COLUMN "element_definition_id" TO "node_definition_id";
ALTER TABLE "chat_threads" RENAME COLUMN "routine_id" TO "workflow_id";
ALTER TABLE "mcp_access_tokens" RENAME COLUMN "element_keys" TO "node_keys";
ALTER TABLE "chat_messages" RENAME COLUMN "draft_prompt" TO "draft_workflow";

-- ── Констрейнты (PK/FK) ──
ALTER TABLE "alerts" RENAME CONSTRAINT "alerts_routine_id_fkey" TO "alerts_workflow_id_fkey";
ALTER TABLE "alerts" RENAME CONSTRAINT "alerts_run_id_fkey" TO "alerts_workflow_run_id_fkey";
ALTER TABLE "chat_threads" RENAME CONSTRAINT "chat_threads_routine_id_fkey" TO "chat_threads_workflow_id_fkey";
ALTER TABLE "edges" RENAME CONSTRAINT "edges_routine_version_id_fkey" TO "edges_workflow_version_id_fkey";
ALTER TABLE "node_definitions" RENAME CONSTRAINT "element_definitions_pkey" TO "node_definitions_pkey";
ALTER TABLE "node_definitions" RENAME CONSTRAINT "element_definitions_tenant_id_fkey" TO "node_definitions_tenant_id_fkey";
ALTER TABLE "node_states" RENAME CONSTRAINT "element_states_pkey" TO "node_states_pkey";
ALTER TABLE "node_states" RENAME CONSTRAINT "element_states_routine_id_fkey" TO "node_states_workflow_id_fkey";
ALTER TABLE "node_states" RENAME CONSTRAINT "element_states_tenant_id_fkey" TO "node_states_tenant_id_fkey";
ALTER TABLE "node_instances" RENAME CONSTRAINT "node_instances_element_definition_id_fkey" TO "node_instances_node_definition_id_fkey";
ALTER TABLE "node_instances" RENAME CONSTRAINT "node_instances_routine_id_fkey" TO "node_instances_workflow_id_fkey";
ALTER TABLE "node_instances" RENAME CONSTRAINT "node_instances_routine_version_id_fkey" TO "node_instances_workflow_version_id_fkey";
ALTER TABLE "execution_snapshots" RENAME CONSTRAINT "payload_snapshots_pkey" TO "execution_snapshots_pkey";
ALTER TABLE "execution_snapshots" RENAME CONSTRAINT "payload_snapshots_run_id_fkey" TO "execution_snapshots_workflow_run_id_fkey";
ALTER TABLE "execution_snapshots" RENAME CONSTRAINT "payload_snapshots_tenant_id_fkey" TO "execution_snapshots_tenant_id_fkey";
ALTER TABLE "workflow_versions" RENAME CONSTRAINT "routine_versions_pkey" TO "workflow_versions_pkey";
ALTER TABLE "workflow_versions" RENAME CONSTRAINT "routine_versions_routine_id_fkey" TO "workflow_versions_workflow_id_fkey";
ALTER TABLE "workflow_versions" RENAME CONSTRAINT "routine_versions_tenant_id_fkey" TO "workflow_versions_tenant_id_fkey";
ALTER TABLE "workflows" RENAME CONSTRAINT "routines_draft_version_id_fkey" TO "workflows_draft_version_id_fkey";
ALTER TABLE "workflows" RENAME CONSTRAINT "routines_folder_id_fkey" TO "workflows_folder_id_fkey";
ALTER TABLE "workflows" RENAME CONSTRAINT "routines_pkey" TO "workflows_pkey";
ALTER TABLE "workflows" RENAME CONSTRAINT "routines_published_version_id_fkey" TO "workflows_published_version_id_fkey";
ALTER TABLE "workflows" RENAME CONSTRAINT "routines_tenant_id_fkey" TO "workflows_tenant_id_fkey";
ALTER TABLE "workflows" RENAME CONSTRAINT "routines_worktree_job_id_fkey" TO "workflows_worktree_job_id_fkey";
ALTER TABLE "workflow_run_items" RENAME CONSTRAINT "run_items_pkey" TO "workflow_run_items_pkey";
ALTER TABLE "workflow_run_items" RENAME CONSTRAINT "run_items_run_id_fkey" TO "workflow_run_items_workflow_run_id_fkey";
ALTER TABLE "workflow_run_items" RENAME CONSTRAINT "run_items_tenant_id_fkey" TO "workflow_run_items_tenant_id_fkey";
ALTER TABLE "workflow_run_steps" RENAME CONSTRAINT "run_steps_node_instance_id_fkey" TO "workflow_run_steps_node_instance_id_fkey";
ALTER TABLE "workflow_run_steps" RENAME CONSTRAINT "run_steps_pkey" TO "workflow_run_steps_pkey";
ALTER TABLE "workflow_run_steps" RENAME CONSTRAINT "run_steps_run_id_fkey" TO "workflow_run_steps_workflow_run_id_fkey";
ALTER TABLE "workflow_run_steps" RENAME CONSTRAINT "run_steps_run_item_id_fkey" TO "workflow_run_steps_run_item_id_fkey";
ALTER TABLE "workflow_run_steps" RENAME CONSTRAINT "run_steps_tenant_id_fkey" TO "workflow_run_steps_tenant_id_fkey";
ALTER TABLE "workflow_runs" RENAME CONSTRAINT "runs_pkey" TO "workflow_runs_pkey";
ALTER TABLE "workflow_runs" RENAME CONSTRAINT "runs_routine_id_fkey" TO "workflow_runs_workflow_id_fkey";
ALTER TABLE "workflow_runs" RENAME CONSTRAINT "runs_routine_version_id_fkey" TO "workflow_runs_workflow_version_id_fkey";
ALTER TABLE "workflow_runs" RENAME CONSTRAINT "runs_tenant_id_fkey" TO "workflow_runs_tenant_id_fkey";
ALTER TABLE "workflow_runs" RENAME CONSTRAINT "runs_trigger_id_fkey" TO "workflow_runs_trigger_id_fkey";
ALTER TABLE "trigger_states" RENAME CONSTRAINT "triggers_pkey" TO "trigger_states_pkey";
ALTER TABLE "trigger_states" RENAME CONSTRAINT "triggers_routine_id_fkey" TO "trigger_states_workflow_id_fkey";
ALTER TABLE "trigger_states" RENAME CONSTRAINT "triggers_routine_version_id_fkey" TO "trigger_states_workflow_version_id_fkey";
ALTER TABLE "trigger_states" RENAME CONSTRAINT "triggers_tenant_id_fkey" TO "trigger_states_tenant_id_fkey";
ALTER TABLE "worktrees" RENAME CONSTRAINT "worktrees_element_definition_id_fkey" TO "worktrees_node_definition_id_fkey";
ALTER TABLE "worktrees" RENAME CONSTRAINT "worktrees_routine_id_fkey" TO "worktrees_workflow_id_fkey";

-- ── Индексы (уникальные и обычные) ──
ALTER INDEX "alerts_routine_id_idx" RENAME TO "alerts_workflow_id_idx";
ALTER INDEX "alerts_run_id_idx" RENAME TO "alerts_workflow_run_id_idx";
ALTER INDEX "chat_threads_routine_id_idx" RENAME TO "chat_threads_workflow_id_idx";
ALTER INDEX "edges_routine_version_id_idx" RENAME TO "edges_workflow_version_id_idx";
ALTER INDEX "element_definitions_tenant_id_key_version_key" RENAME TO "node_definitions_tenant_id_key_version_key";
ALTER INDEX "element_states_routine_id_node_key_scope_key_key" RENAME TO "node_states_workflow_id_node_key_scope_key_key";
ALTER INDEX "element_states_tenant_id_idx" RENAME TO "node_states_tenant_id_idx";
ALTER INDEX "node_instances_element_definition_id_idx" RENAME TO "node_instances_node_definition_id_idx";
ALTER INDEX "node_instances_routine_id_node_key_idx" RENAME TO "node_instances_workflow_id_node_key_idx";
ALTER INDEX "node_instances_routine_version_id_node_key_key" RENAME TO "node_instances_workflow_version_id_node_key_key";
ALTER INDEX "payload_snapshots_run_id_idx" RENAME TO "execution_snapshots_workflow_run_id_idx";
ALTER INDEX "payload_snapshots_tenant_id_idx" RENAME TO "execution_snapshots_tenant_id_idx";
ALTER INDEX "routine_versions_routine_id_version_key" RENAME TO "workflow_versions_workflow_id_version_key";
ALTER INDEX "routine_versions_tenant_id_idx" RENAME TO "workflow_versions_tenant_id_idx";
ALTER INDEX "routines_draft_version_id_key" RENAME TO "workflows_draft_version_id_key";
ALTER INDEX "routines_folder_id_idx" RENAME TO "workflows_folder_id_idx";
ALTER INDEX "routines_published_version_id_key" RENAME TO "workflows_published_version_id_key";
ALTER INDEX "routines_tenant_id_slug_key" RENAME TO "workflows_tenant_id_slug_key";
ALTER INDEX "routines_worktree_job_id_idx" RENAME TO "workflows_worktree_job_id_idx";
ALTER INDEX "run_items_run_id_item_key_key" RENAME TO "workflow_run_items_workflow_run_id_item_key_key";
ALTER INDEX "run_items_tenant_id_idx" RENAME TO "workflow_run_items_tenant_id_idx";
ALTER INDEX "run_steps_node_instance_id_idx" RENAME TO "workflow_run_steps_node_instance_id_idx";
ALTER INDEX "run_steps_run_id_status_idx" RENAME TO "workflow_run_steps_workflow_run_id_status_idx";
ALTER INDEX "run_steps_run_item_id_idx" RENAME TO "workflow_run_steps_run_item_id_idx";
ALTER INDEX "run_steps_tenant_id_idx" RENAME TO "workflow_run_steps_tenant_id_idx";
ALTER INDEX "runs_routine_id_queued_at_idx" RENAME TO "workflow_runs_workflow_id_queued_at_idx";
ALTER INDEX "runs_routine_version_id_idx" RENAME TO "workflow_runs_workflow_version_id_idx";
ALTER INDEX "runs_tenant_id_status_idx" RENAME TO "workflow_runs_tenant_id_status_idx";
ALTER INDEX "runs_trigger_id_idx" RENAME TO "workflow_runs_trigger_id_idx";
ALTER INDEX "token_usage_routine_id_at_idx" RENAME TO "token_usage_workflow_id_at_idx";
ALTER INDEX "triggers_routine_id_trigger_key_idx" RENAME TO "trigger_states_workflow_id_trigger_key_idx";
ALTER INDEX "triggers_routine_version_id_trigger_key_key" RENAME TO "trigger_states_workflow_version_id_trigger_key_key";
ALTER INDEX "triggers_tenant_id_idx" RENAME TO "trigger_states_tenant_id_idx";
ALTER INDEX "worktrees_element_definition_id_idx" RENAME TO "worktrees_node_definition_id_idx";
ALTER INDEX "worktrees_routine_id_idx" RENAME TO "worktrees_workflow_id_idx";

-- ── Новые колонки (§8.2) ──
ALTER TABLE "workflows" ADD COLUMN "namespace" TEXT NOT NULL DEFAULT 'default';
ALTER TABLE "chat_threads" ADD COLUMN "namespace" TEXT NOT NULL DEFAULT 'default';
ALTER TABLE "secrets" ADD COLUMN "namespace" TEXT NOT NULL DEFAULT 'default';
ALTER TABLE "node_definitions" ADD COLUMN "namespace" TEXT NOT NULL DEFAULT 'default',
  ADD COLUMN "visibility" "node_visibility" NOT NULL DEFAULT 'private',
  ADD COLUMN "mcp_tool_name" TEXT,
  ADD COLUMN "scopes" TEXT[] DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN "input_ports" JSONB,
  ADD COLUMN "output_ports" JSONB;
ALTER TABLE "chat_messages" ADD COLUMN "cards" JSONB, ADD COLUMN "tool_calls" JSONB;

-- trigger_states: ключ TRIGGER-узла (V2: COALESCE(source_node_key, trigger_key)) + хэш токена вебхука.
ALTER TABLE "trigger_states" ADD COLUMN "node_key" TEXT, ADD COLUMN "secret_hash" TEXT;
UPDATE "trigger_states" SET "node_key" = COALESCE("source_node_key", "trigger_key");
ALTER TABLE "trigger_states" ALTER COLUMN "node_key" SET NOT NULL;
CREATE UNIQUE INDEX "trigger_states_workflow_version_id_node_key_key" ON "trigger_states"("workflow_version_id", "node_key");
