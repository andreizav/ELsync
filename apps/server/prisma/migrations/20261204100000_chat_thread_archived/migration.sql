-- Архив тредов чата: аддитивная колонка, существующие данные не меняются.
ALTER TABLE "chat_threads" ADD COLUMN "archived_at" TIMESTAMP(3);
