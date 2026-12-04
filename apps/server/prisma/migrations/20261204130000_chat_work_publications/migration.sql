-- Режим /work чата и публикации: аддитивные nullable-колонки, существующие данные не меняются.
-- Права моделей CLI-агента в чате ({ default, models }: 'read' | 'work'); NULL — /work разрешён всем.
ALTER TABLE "cli_agents" ADD COLUMN "chat_access" JSONB;
-- Откат публикации: revert-коммит в main и время отката.
ALTER TABLE "worktrees" ADD COLUMN "revert_commit" TEXT;
ALTER TABLE "worktrees" ADD COLUMN "reverted_at" TIMESTAMP(3);
