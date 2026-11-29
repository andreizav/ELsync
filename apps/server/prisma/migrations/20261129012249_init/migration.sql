-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- pgvector: резерв на случай работы без Qdrant; в Фазе 1 кодом не используется (§6).
CREATE EXTENSION IF NOT EXISTS "vector";

-- CreateEnum
CREATE TYPE "role" AS ENUM ('OWNER', 'ADMIN', 'CONSOLE_RESTRICTED', 'CHILD_SOURCE_ONLY');

-- CreateEnum
CREATE TYPE "lifecycle" AS ENUM ('DRAFT', 'DEMO', 'PUBLISHED', 'ARCHIVED');

-- CreateEnum
CREATE TYPE "element_kind" AS ENUM ('SOURCE', 'MANIPULATOR', 'RECEIVER');

-- CreateEnum
CREATE TYPE "element_origin" AS ENUM ('BUILTIN', 'GENERATED');

-- CreateEnum
CREATE TYPE "execution_mode" AS ENUM ('auto', 'step_confirm');

-- CreateEnum
CREATE TYPE "context_mode" AS ENUM ('result_only', 'full_history');

-- CreateEnum
CREATE TYPE "trigger_type" AS ENUM ('MANUAL', 'CRON', 'CALENDAR', 'FILE_WATCH', 'DRIVE_CHANGES', 'EVENT');

-- CreateEnum
CREATE TYPE "run_status" AS ENUM ('QUEUED', 'RUNNING', 'AWAITING_CONFIRM', 'PAUSED_ALERT', 'SUCCEEDED', 'PARTIAL', 'FAILED', 'ABORTED');

-- CreateEnum
CREATE TYPE "step_status" AS ENUM ('PENDING', 'RUNNING', 'AWAITING_CONFIRM', 'SUCCEEDED', 'SKIPPED', 'FAILED');

-- CreateEnum
CREATE TYPE "run_target" AS ENUM ('MAIN', 'PREVIEW');

-- CreateEnum
CREATE TYPE "alert_status" AS ENUM ('OPEN', 'RESOLVING', 'RESOLVED');

-- CreateEnum
CREATE TYPE "device_category" AS ENUM ('SERVER', 'CONTROL_CONSOLE', 'EXTERNAL_HDD', 'MOBILE_PHONE', 'LAN_ONLY', 'SPECIALIZED');

-- CreateEnum
CREATE TYPE "provider_type" AS ENUM ('ANTHROPIC', 'GEMINI', 'OLLAMA', 'OPENAI_COMPAT');

-- CreateEnum
CREATE TYPE "cli_agent_type" AS ENUM ('CLAUDE_CLI', 'GEMINI_CLI');

-- CreateEnum
CREATE TYPE "worktree_kind" AS ENUM ('ROUTINE', 'ELEMENT', 'SETTING');

-- CreateEnum
CREATE TYPE "worktree_status" AS ENUM ('CREATING', 'ACTIVE', 'TESTING', 'READY', 'MERGING', 'MERGED', 'DISCARDED', 'FAILED');

-- CreateEnum
CREATE TYPE "agent_job_status" AS ENUM ('QUEUED', 'PREPARING', 'RUNNING', 'WAITING_USER', 'TESTING', 'READY_FOR_REVIEW', 'PUBLISHING', 'PUBLISHED', 'FAILED', 'DISCARDED');

-- CreateEnum
CREATE TYPE "input_kind" AS ENUM ('TEXT', 'SECRET', 'QR', 'CONFIRM', 'CHOICE', 'FOLDER_PICK', 'OAUTH_CONNECT', 'INSTRUCTIONS');

-- CreateEnum
CREATE TYPE "input_status" AS ENUM ('PENDING', 'ANSWERED', 'CANCELLED', 'EXPIRED');

-- CreateEnum
CREATE TYPE "dedup_status" AS ENUM ('IN_PROGRESS', 'DONE', 'FAILED');

-- CreateTable
CREATE TABLE "tenants" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "tenants_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "users" (
    "id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "email" TEXT,
    "display_name" TEXT NOT NULL,
    "role" "role" NOT NULL DEFAULT 'OWNER',
    "google_sub" TEXT,
    "is_local_owner" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_login_at" TIMESTAMP(3),

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "access_grants" (
    "id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "user_id" TEXT,
    "device_id" TEXT,
    "scope" TEXT NOT NULL,
    "actions" TEXT[],
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "access_grants_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "auth_sessions" (
    "id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "token_hash" TEXT NOT NULL,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "auth_sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "folders" (
    "id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "parent_id" TEXT,
    "name" TEXT NOT NULL,
    "sort_order" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "folders_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "routines" (
    "id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "folder_id" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "status" "lifecycle" NOT NULL DEFAULT 'DRAFT',
    "execution_mode" "execution_mode" NOT NULL DEFAULT 'auto',
    "concurrency" INTEGER NOT NULL DEFAULT 1,
    "priority" INTEGER NOT NULL DEFAULT 0,
    "draft_version_id" TEXT,
    "published_version_id" TEXT,
    "worktree_job_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "routines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "routine_versions" (
    "id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "routine_id" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "status" "lifecycle" NOT NULL,
    "graph" JSONB NOT NULL,
    "git_branch" TEXT,
    "git_commit" TEXT,
    "created_by" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "routine_versions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "node_instances" (
    "id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "routine_id" TEXT NOT NULL,
    "routine_version_id" TEXT NOT NULL,
    "element_definition_id" TEXT NOT NULL,
    "node_key" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "config" JSONB NOT NULL,
    "context_mode" "context_mode" NOT NULL DEFAULT 'result_only',
    "preserve_incoming_kind" BOOLEAN NOT NULL DEFAULT true,
    "status" "lifecycle" NOT NULL,
    "approved_at" TIMESTAMP(3),
    "position_x" DOUBLE PRECISION NOT NULL,
    "position_y" DOUBLE PRECISION NOT NULL,

    CONSTRAINT "node_instances_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "edges" (
    "id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "routine_version_id" TEXT NOT NULL,
    "from_node_key" TEXT NOT NULL,
    "to_node_key" TEXT NOT NULL,
    "from_port" TEXT,
    "to_port" TEXT,

    CONSTRAINT "edges_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "triggers" (
    "id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "routine_id" TEXT NOT NULL,
    "routine_version_id" TEXT NOT NULL,
    "trigger_key" TEXT NOT NULL,
    "type" "trigger_type" NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "source_node_key" TEXT,
    "config" JSONB NOT NULL,
    "cursor" JSONB,
    "cursor_fingerprint" TEXT,

    CONSTRAINT "triggers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "element_definitions" (
    "id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "version" TEXT NOT NULL,
    "kind" "element_kind" NOT NULL,
    "origin" "element_origin" NOT NULL,
    "status" "lifecycle" NOT NULL,
    "name" JSONB NOT NULL,
    "description" JSONB NOT NULL,
    "config_schema" JSONB NOT NULL,
    "input_kinds" TEXT[],
    "output_kinds" TEXT[],
    "required_secrets" TEXT[],
    "implementation_path" TEXT NOT NULL,
    "git_branch" TEXT,
    "git_commit" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "element_definitions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "element_states" (
    "id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "routine_id" TEXT NOT NULL,
    "node_key" TEXT NOT NULL,
    "scope" TEXT NOT NULL DEFAULT 'main',
    "key" TEXT NOT NULL,
    "value" JSONB NOT NULL,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "element_states_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "runs" (
    "id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "routine_id" TEXT NOT NULL,
    "routine_version_id" TEXT NOT NULL,
    "status" "run_status" NOT NULL DEFAULT 'QUEUED',
    "target" "run_target" NOT NULL DEFAULT 'MAIN',
    "preview_job_id" TEXT,
    "trigger_type" "trigger_type" NOT NULL,
    "trigger_id" TEXT,
    "priority" INTEGER NOT NULL,
    "origin" JSONB NOT NULL,
    "items_total" INTEGER,
    "items_done" INTEGER NOT NULL DEFAULT 0,
    "items_failed" INTEGER NOT NULL DEFAULT 0,
    "items_skipped" INTEGER NOT NULL DEFAULT 0,
    "reprocess" BOOLEAN NOT NULL DEFAULT false,
    "queued_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "started_at" TIMESTAMP(3),
    "finished_at" TIMESTAMP(3),
    "error" JSONB,

    CONSTRAINT "runs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "run_items" (
    "id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "run_id" TEXT NOT NULL,
    "item_key" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "status" "step_status" NOT NULL,

    CONSTRAINT "run_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "run_steps" (
    "id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "run_id" TEXT NOT NULL,
    "run_item_id" TEXT NOT NULL,
    "node_instance_id" TEXT NOT NULL,
    "node_key" TEXT NOT NULL,
    "status" "step_status" NOT NULL,
    "attempt" INTEGER NOT NULL DEFAULT 0,
    "input_snapshot_id" TEXT,
    "output_snapshot_id" TEXT,
    "error" JSONB,
    "started_at" TIMESTAMP(3),
    "finished_at" TIMESTAMP(3),
    "duration_ms" INTEGER,

    CONSTRAINT "run_steps_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payload_snapshots" (
    "id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "run_id" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "payload_snapshots_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "dedup_entries" (
    "id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "namespace" TEXT NOT NULL,
    "dedup_key" TEXT NOT NULL,
    "status" "dedup_status" NOT NULL,
    "run_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finalized_at" TIMESTAMP(3),

    CONSTRAINT "dedup_entries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "alerts" (
    "id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "run_id" TEXT NOT NULL,
    "step_id" TEXT NOT NULL,
    "routine_id" TEXT NOT NULL,
    "severity" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "device_id" TEXT,
    "account_id" TEXT,
    "actions" TEXT[],
    "allow_free_text" BOOLEAN NOT NULL DEFAULT true,
    "free_text" TEXT,
    "status" "alert_status" NOT NULL DEFAULT 'OPEN',
    "resolution" JSONB,
    "channels" TEXT[],
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolved_at" TIMESTAMP(3),

    CONSTRAINT "alerts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "secrets" (
    "id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "ciphertext" BYTEA NOT NULL,
    "iv" BYTEA NOT NULL,
    "auth_tag" BYTEA NOT NULL,
    "key_version" INTEGER NOT NULL DEFAULT 1,
    "last4" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "secrets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "setting_definitions" (
    "id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "group" TEXT NOT NULL,
    "label" JSONB NOT NULL,
    "help" JSONB,
    "type" TEXT NOT NULL,
    "options" TEXT[],
    "required" BOOLEAN NOT NULL,
    "origin" "element_origin" NOT NULL,

    CONSTRAINT "setting_definitions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "setting_values" (
    "id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "definition_id" TEXT NOT NULL,
    "value" JSONB,
    "secret_id" TEXT,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "setting_values_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ai_providers" (
    "id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "type" "provider_type" NOT NULL,
    "name" TEXT NOT NULL,
    "base_url" TEXT,
    "secret_id" TEXT,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "last_check_at" TIMESTAMP(3),
    "last_check_ok" BOOLEAN,

    CONSTRAINT "ai_providers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "model_profiles" (
    "id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "purpose" TEXT NOT NULL,
    "primary" JSONB NOT NULL,
    "fallbacks" JSONB NOT NULL,

    CONSTRAINT "model_profiles_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "model_prices" (
    "id" TEXT NOT NULL,
    "provider" "provider_type" NOT NULL,
    "model_id" TEXT NOT NULL,
    "input_per_mtok" DECIMAL(65,30) NOT NULL,
    "output_per_mtok" DECIMAL(65,30) NOT NULL,
    "cache_read_per_mtok" DECIMAL(65,30),
    "cache_write_per_mtok" DECIMAL(65,30),
    "valid_from" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "model_prices_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "token_usage" (
    "id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "provider" "provider_type" NOT NULL,
    "model_id" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "routine_id" TEXT,
    "run_id" TEXT,
    "agent_job_id" TEXT,
    "node_key" TEXT,
    "input_tokens" INTEGER NOT NULL,
    "output_tokens" INTEGER NOT NULL,
    "cache_read_tokens" INTEGER NOT NULL DEFAULT 0,
    "cache_write_tokens" INTEGER NOT NULL DEFAULT 0,
    "cost_usd" DECIMAL(65,30),
    "cost_source" TEXT NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "token_usage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cli_agents" (
    "id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "type" "cli_agent_type" NOT NULL,
    "bin_path" TEXT NOT NULL,
    "version" TEXT,
    "is_default" BOOLEAN NOT NULL DEFAULT false,
    "auth_mode" TEXT NOT NULL,
    "secret_id" TEXT,
    "last_check_at" TIMESTAMP(3),
    "last_check_ok" BOOLEAN,
    "last_check_output" TEXT,

    CONSTRAINT "cli_agents_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "oauth_connections" (
    "id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "account_email" TEXT NOT NULL,
    "scopes" TEXT[],
    "refresh_secret_id" TEXT NOT NULL,
    "scope_upgrades" JSONB NOT NULL DEFAULT '[]',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "oauth_connections_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "worktrees" (
    "id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "kind" "worktree_kind" NOT NULL,
    "slug" TEXT NOT NULL,
    "branch" TEXT NOT NULL,
    "path" TEXT NOT NULL,
    "base_commit" TEXT NOT NULL,
    "head_commit" TEXT,
    "merge_commit" TEXT,
    "status" "worktree_status" NOT NULL,
    "preview_port" INTEGER,
    "preview_pid" INTEGER,
    "preview_url" TEXT,
    "routine_id" TEXT,
    "element_definition_id" TEXT,
    "setting_key" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "merged_at" TIMESTAMP(3),
    "removed_at" TIMESTAMP(3),

    CONSTRAINT "worktrees_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "agent_jobs" (
    "id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "worktree_id" TEXT,
    "kind" TEXT NOT NULL,
    "status" "agent_job_status" NOT NULL,
    "prompt" JSONB NOT NULL,
    "cli_agent_id" TEXT NOT NULL,
    "cli_session_id" TEXT,
    "node_key" TEXT,
    "summary" TEXT,
    "error" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "started_at" TIMESTAMP(3),
    "finished_at" TIMESTAMP(3),

    CONSTRAINT "agent_jobs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "agent_messages" (
    "id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "job_id" TEXT NOT NULL,
    "node_key" TEXT,
    "role" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "content" JSONB NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "agent_messages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "user_input_requests" (
    "id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "job_id" TEXT NOT NULL,
    "kind" "input_kind" NOT NULL,
    "title" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "options" JSONB,
    "setting_key" TEXT,
    "qr_payload" TEXT,
    "status" "input_status" NOT NULL DEFAULT 'PENDING',
    "answer" JSONB,
    "expires_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "answered_at" TIMESTAMP(3),

    CONSTRAINT "user_input_requests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "devices" (
    "id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "category" "device_category" NOT NULL,
    "subtype" TEXT,
    "status" TEXT NOT NULL DEFAULT 'UNKNOWN',
    "capabilities" TEXT[],
    "network_policy" TEXT NOT NULL DEFAULT 'LOCAL',
    "meta" JSONB NOT NULL,
    "last_seen_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "devices_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "audit_logs" (
    "id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "actor_user_id" TEXT,
    "actor_agent_job_id" TEXT,
    "action" TEXT NOT NULL,
    "target" TEXT NOT NULL,
    "details" JSONB NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "audit_logs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "users_google_sub_key" ON "users"("google_sub");

-- CreateIndex
CREATE UNIQUE INDEX "users_tenant_id_email_key" ON "users"("tenant_id", "email");

-- CreateIndex
CREATE INDEX "access_grants_tenant_id_idx" ON "access_grants"("tenant_id");

-- CreateIndex
CREATE INDEX "access_grants_user_id_idx" ON "access_grants"("user_id");

-- CreateIndex
CREATE INDEX "access_grants_device_id_idx" ON "access_grants"("device_id");

-- CreateIndex
CREATE UNIQUE INDEX "auth_sessions_token_hash_key" ON "auth_sessions"("token_hash");

-- CreateIndex
CREATE INDEX "auth_sessions_tenant_id_idx" ON "auth_sessions"("tenant_id");

-- CreateIndex
CREATE INDEX "auth_sessions_user_id_idx" ON "auth_sessions"("user_id");

-- CreateIndex
CREATE INDEX "folders_parent_id_idx" ON "folders"("parent_id");

-- CreateIndex
CREATE UNIQUE INDEX "folders_tenant_id_parent_id_name_key" ON "folders"("tenant_id", "parent_id", "name");

-- CreateIndex
CREATE UNIQUE INDEX "routines_draft_version_id_key" ON "routines"("draft_version_id");

-- CreateIndex
CREATE UNIQUE INDEX "routines_published_version_id_key" ON "routines"("published_version_id");

-- CreateIndex
CREATE INDEX "routines_folder_id_idx" ON "routines"("folder_id");

-- CreateIndex
CREATE INDEX "routines_worktree_job_id_idx" ON "routines"("worktree_job_id");

-- CreateIndex
CREATE UNIQUE INDEX "routines_tenant_id_slug_key" ON "routines"("tenant_id", "slug");

-- CreateIndex
CREATE INDEX "routine_versions_tenant_id_idx" ON "routine_versions"("tenant_id");

-- CreateIndex
CREATE UNIQUE INDEX "routine_versions_routine_id_version_key" ON "routine_versions"("routine_id", "version");

-- CreateIndex
CREATE INDEX "node_instances_routine_id_node_key_idx" ON "node_instances"("routine_id", "node_key");

-- CreateIndex
CREATE INDEX "node_instances_tenant_id_idx" ON "node_instances"("tenant_id");

-- CreateIndex
CREATE INDEX "node_instances_element_definition_id_idx" ON "node_instances"("element_definition_id");

-- CreateIndex
CREATE UNIQUE INDEX "node_instances_routine_version_id_node_key_key" ON "node_instances"("routine_version_id", "node_key");

-- CreateIndex
CREATE INDEX "edges_tenant_id_idx" ON "edges"("tenant_id");

-- CreateIndex
CREATE INDEX "edges_routine_version_id_idx" ON "edges"("routine_version_id");

-- CreateIndex
CREATE INDEX "triggers_routine_id_trigger_key_idx" ON "triggers"("routine_id", "trigger_key");

-- CreateIndex
CREATE INDEX "triggers_tenant_id_idx" ON "triggers"("tenant_id");

-- CreateIndex
CREATE UNIQUE INDEX "triggers_routine_version_id_trigger_key_key" ON "triggers"("routine_version_id", "trigger_key");

-- CreateIndex
CREATE UNIQUE INDEX "element_definitions_tenant_id_key_version_key" ON "element_definitions"("tenant_id", "key", "version");

-- CreateIndex
CREATE INDEX "element_states_tenant_id_idx" ON "element_states"("tenant_id");

-- CreateIndex
CREATE UNIQUE INDEX "element_states_routine_id_node_key_scope_key_key" ON "element_states"("routine_id", "node_key", "scope", "key");

-- CreateIndex
CREATE INDEX "runs_routine_id_queued_at_idx" ON "runs"("routine_id", "queued_at");

-- CreateIndex
CREATE INDEX "runs_tenant_id_status_idx" ON "runs"("tenant_id", "status");

-- CreateIndex
CREATE INDEX "runs_routine_version_id_idx" ON "runs"("routine_version_id");

-- CreateIndex
CREATE INDEX "runs_trigger_id_idx" ON "runs"("trigger_id");

-- CreateIndex
CREATE INDEX "run_items_tenant_id_idx" ON "run_items"("tenant_id");

-- CreateIndex
CREATE UNIQUE INDEX "run_items_run_id_item_key_key" ON "run_items"("run_id", "item_key");

-- CreateIndex
CREATE INDEX "run_steps_run_id_status_idx" ON "run_steps"("run_id", "status");

-- CreateIndex
CREATE INDEX "run_steps_tenant_id_idx" ON "run_steps"("tenant_id");

-- CreateIndex
CREATE INDEX "run_steps_run_item_id_idx" ON "run_steps"("run_item_id");

-- CreateIndex
CREATE INDEX "run_steps_node_instance_id_idx" ON "run_steps"("node_instance_id");

-- CreateIndex
CREATE INDEX "payload_snapshots_tenant_id_idx" ON "payload_snapshots"("tenant_id");

-- CreateIndex
CREATE INDEX "payload_snapshots_run_id_idx" ON "payload_snapshots"("run_id");

-- CreateIndex
CREATE UNIQUE INDEX "dedup_entries_tenant_id_namespace_dedup_key_key" ON "dedup_entries"("tenant_id", "namespace", "dedup_key");

-- CreateIndex
CREATE INDEX "alerts_tenant_id_status_idx" ON "alerts"("tenant_id", "status");

-- CreateIndex
CREATE INDEX "alerts_run_id_idx" ON "alerts"("run_id");

-- CreateIndex
CREATE INDEX "alerts_step_id_idx" ON "alerts"("step_id");

-- CreateIndex
CREATE INDEX "alerts_routine_id_idx" ON "alerts"("routine_id");

-- CreateIndex
CREATE UNIQUE INDEX "secrets_tenant_id_name_key" ON "secrets"("tenant_id", "name");

-- CreateIndex
CREATE UNIQUE INDEX "setting_definitions_tenant_id_key_key" ON "setting_definitions"("tenant_id", "key");

-- CreateIndex
CREATE UNIQUE INDEX "setting_values_definition_id_key" ON "setting_values"("definition_id");

-- CreateIndex
CREATE INDEX "setting_values_tenant_id_idx" ON "setting_values"("tenant_id");

-- CreateIndex
CREATE INDEX "setting_values_secret_id_idx" ON "setting_values"("secret_id");

-- CreateIndex
CREATE INDEX "ai_providers_tenant_id_idx" ON "ai_providers"("tenant_id");

-- CreateIndex
CREATE INDEX "ai_providers_secret_id_idx" ON "ai_providers"("secret_id");

-- CreateIndex
CREATE UNIQUE INDEX "model_profiles_tenant_id_purpose_key" ON "model_profiles"("tenant_id", "purpose");

-- CreateIndex
CREATE UNIQUE INDEX "model_prices_provider_model_id_valid_from_key" ON "model_prices"("provider", "model_id", "valid_from");

-- CreateIndex
CREATE INDEX "token_usage_tenant_id_at_idx" ON "token_usage"("tenant_id", "at");

-- CreateIndex
CREATE INDEX "token_usage_routine_id_at_idx" ON "token_usage"("routine_id", "at");

-- CreateIndex
CREATE INDEX "cli_agents_tenant_id_idx" ON "cli_agents"("tenant_id");

-- CreateIndex
CREATE INDEX "cli_agents_secret_id_idx" ON "cli_agents"("secret_id");

-- CreateIndex
CREATE INDEX "oauth_connections_refresh_secret_id_idx" ON "oauth_connections"("refresh_secret_id");

-- CreateIndex
CREATE UNIQUE INDEX "oauth_connections_tenant_id_provider_account_email_key" ON "oauth_connections"("tenant_id", "provider", "account_email");

-- CreateIndex
CREATE UNIQUE INDEX "worktrees_branch_key" ON "worktrees"("branch");

-- CreateIndex
CREATE UNIQUE INDEX "worktrees_path_key" ON "worktrees"("path");

-- CreateIndex
CREATE INDEX "worktrees_tenant_id_idx" ON "worktrees"("tenant_id");

-- CreateIndex
CREATE INDEX "worktrees_routine_id_idx" ON "worktrees"("routine_id");

-- CreateIndex
CREATE INDEX "worktrees_element_definition_id_idx" ON "worktrees"("element_definition_id");

-- CreateIndex
CREATE INDEX "agent_jobs_tenant_id_idx" ON "agent_jobs"("tenant_id");

-- CreateIndex
CREATE INDEX "agent_jobs_worktree_id_idx" ON "agent_jobs"("worktree_id");

-- CreateIndex
CREATE INDEX "agent_jobs_cli_agent_id_idx" ON "agent_jobs"("cli_agent_id");

-- CreateIndex
CREATE INDEX "agent_messages_tenant_id_idx" ON "agent_messages"("tenant_id");

-- CreateIndex
CREATE INDEX "agent_messages_job_id_created_at_idx" ON "agent_messages"("job_id", "created_at");

-- CreateIndex
CREATE INDEX "user_input_requests_tenant_id_status_idx" ON "user_input_requests"("tenant_id", "status");

-- CreateIndex
CREATE INDEX "user_input_requests_job_id_status_idx" ON "user_input_requests"("job_id", "status");

-- CreateIndex
CREATE INDEX "devices_tenant_id_idx" ON "devices"("tenant_id");

-- CreateIndex
CREATE INDEX "audit_logs_tenant_id_at_idx" ON "audit_logs"("tenant_id", "at");

-- AddForeignKey
ALTER TABLE "users" ADD CONSTRAINT "users_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "access_grants" ADD CONSTRAINT "access_grants_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "access_grants" ADD CONSTRAINT "access_grants_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "access_grants" ADD CONSTRAINT "access_grants_device_id_fkey" FOREIGN KEY ("device_id") REFERENCES "devices"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "auth_sessions" ADD CONSTRAINT "auth_sessions_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "auth_sessions" ADD CONSTRAINT "auth_sessions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "folders" ADD CONSTRAINT "folders_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "folders" ADD CONSTRAINT "folders_parent_id_fkey" FOREIGN KEY ("parent_id") REFERENCES "folders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "routines" ADD CONSTRAINT "routines_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "routines" ADD CONSTRAINT "routines_folder_id_fkey" FOREIGN KEY ("folder_id") REFERENCES "folders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "routines" ADD CONSTRAINT "routines_draft_version_id_fkey" FOREIGN KEY ("draft_version_id") REFERENCES "routine_versions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "routines" ADD CONSTRAINT "routines_published_version_id_fkey" FOREIGN KEY ("published_version_id") REFERENCES "routine_versions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "routines" ADD CONSTRAINT "routines_worktree_job_id_fkey" FOREIGN KEY ("worktree_job_id") REFERENCES "agent_jobs"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "routine_versions" ADD CONSTRAINT "routine_versions_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "routine_versions" ADD CONSTRAINT "routine_versions_routine_id_fkey" FOREIGN KEY ("routine_id") REFERENCES "routines"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "node_instances" ADD CONSTRAINT "node_instances_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "node_instances" ADD CONSTRAINT "node_instances_routine_id_fkey" FOREIGN KEY ("routine_id") REFERENCES "routines"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "node_instances" ADD CONSTRAINT "node_instances_routine_version_id_fkey" FOREIGN KEY ("routine_version_id") REFERENCES "routine_versions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "node_instances" ADD CONSTRAINT "node_instances_element_definition_id_fkey" FOREIGN KEY ("element_definition_id") REFERENCES "element_definitions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "edges" ADD CONSTRAINT "edges_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "edges" ADD CONSTRAINT "edges_routine_version_id_fkey" FOREIGN KEY ("routine_version_id") REFERENCES "routine_versions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "triggers" ADD CONSTRAINT "triggers_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "triggers" ADD CONSTRAINT "triggers_routine_id_fkey" FOREIGN KEY ("routine_id") REFERENCES "routines"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "triggers" ADD CONSTRAINT "triggers_routine_version_id_fkey" FOREIGN KEY ("routine_version_id") REFERENCES "routine_versions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "element_definitions" ADD CONSTRAINT "element_definitions_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "element_states" ADD CONSTRAINT "element_states_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "element_states" ADD CONSTRAINT "element_states_routine_id_fkey" FOREIGN KEY ("routine_id") REFERENCES "routines"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "runs" ADD CONSTRAINT "runs_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "runs" ADD CONSTRAINT "runs_routine_id_fkey" FOREIGN KEY ("routine_id") REFERENCES "routines"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "runs" ADD CONSTRAINT "runs_routine_version_id_fkey" FOREIGN KEY ("routine_version_id") REFERENCES "routine_versions"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "runs" ADD CONSTRAINT "runs_trigger_id_fkey" FOREIGN KEY ("trigger_id") REFERENCES "triggers"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "run_items" ADD CONSTRAINT "run_items_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "run_items" ADD CONSTRAINT "run_items_run_id_fkey" FOREIGN KEY ("run_id") REFERENCES "runs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "run_steps" ADD CONSTRAINT "run_steps_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "run_steps" ADD CONSTRAINT "run_steps_run_id_fkey" FOREIGN KEY ("run_id") REFERENCES "runs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "run_steps" ADD CONSTRAINT "run_steps_run_item_id_fkey" FOREIGN KEY ("run_item_id") REFERENCES "run_items"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "run_steps" ADD CONSTRAINT "run_steps_node_instance_id_fkey" FOREIGN KEY ("node_instance_id") REFERENCES "node_instances"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payload_snapshots" ADD CONSTRAINT "payload_snapshots_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payload_snapshots" ADD CONSTRAINT "payload_snapshots_run_id_fkey" FOREIGN KEY ("run_id") REFERENCES "runs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dedup_entries" ADD CONSTRAINT "dedup_entries_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "alerts" ADD CONSTRAINT "alerts_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "alerts" ADD CONSTRAINT "alerts_run_id_fkey" FOREIGN KEY ("run_id") REFERENCES "runs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "alerts" ADD CONSTRAINT "alerts_step_id_fkey" FOREIGN KEY ("step_id") REFERENCES "run_steps"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "alerts" ADD CONSTRAINT "alerts_routine_id_fkey" FOREIGN KEY ("routine_id") REFERENCES "routines"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "secrets" ADD CONSTRAINT "secrets_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "setting_definitions" ADD CONSTRAINT "setting_definitions_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "setting_values" ADD CONSTRAINT "setting_values_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "setting_values" ADD CONSTRAINT "setting_values_definition_id_fkey" FOREIGN KEY ("definition_id") REFERENCES "setting_definitions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "setting_values" ADD CONSTRAINT "setting_values_secret_id_fkey" FOREIGN KEY ("secret_id") REFERENCES "secrets"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ai_providers" ADD CONSTRAINT "ai_providers_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ai_providers" ADD CONSTRAINT "ai_providers_secret_id_fkey" FOREIGN KEY ("secret_id") REFERENCES "secrets"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "model_profiles" ADD CONSTRAINT "model_profiles_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "token_usage" ADD CONSTRAINT "token_usage_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cli_agents" ADD CONSTRAINT "cli_agents_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cli_agents" ADD CONSTRAINT "cli_agents_secret_id_fkey" FOREIGN KEY ("secret_id") REFERENCES "secrets"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "oauth_connections" ADD CONSTRAINT "oauth_connections_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "oauth_connections" ADD CONSTRAINT "oauth_connections_refresh_secret_id_fkey" FOREIGN KEY ("refresh_secret_id") REFERENCES "secrets"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "worktrees" ADD CONSTRAINT "worktrees_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "worktrees" ADD CONSTRAINT "worktrees_routine_id_fkey" FOREIGN KEY ("routine_id") REFERENCES "routines"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "worktrees" ADD CONSTRAINT "worktrees_element_definition_id_fkey" FOREIGN KEY ("element_definition_id") REFERENCES "element_definitions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_jobs" ADD CONSTRAINT "agent_jobs_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_jobs" ADD CONSTRAINT "agent_jobs_worktree_id_fkey" FOREIGN KEY ("worktree_id") REFERENCES "worktrees"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_jobs" ADD CONSTRAINT "agent_jobs_cli_agent_id_fkey" FOREIGN KEY ("cli_agent_id") REFERENCES "cli_agents"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_messages" ADD CONSTRAINT "agent_messages_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_messages" ADD CONSTRAINT "agent_messages_job_id_fkey" FOREIGN KEY ("job_id") REFERENCES "agent_jobs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "user_input_requests" ADD CONSTRAINT "user_input_requests_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "user_input_requests" ADD CONSTRAINT "user_input_requests_job_id_fkey" FOREIGN KEY ("job_id") REFERENCES "agent_jobs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "devices" ADD CONSTRAINT "devices_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
