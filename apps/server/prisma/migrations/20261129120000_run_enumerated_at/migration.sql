-- Аддитивно: отметка завершённого перечисления источников (восстановление запуска, оборванного посреди enumerate)
ALTER TABLE "runs" ADD COLUMN "enumerated_at" TIMESTAMP(3);

-- Уже существующие запуски с items считаем перечисленными (поведение до миграции)
UPDATE "runs" SET "enumerated_at" = COALESCE("started_at", "queued_at")
WHERE EXISTS (SELECT 1 FROM "run_items" WHERE "run_items"."run_id" = "runs"."id");
