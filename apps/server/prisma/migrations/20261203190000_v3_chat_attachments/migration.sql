-- V3-11b: вложения-документы реплик чата (аддитивно, без изменения существующих данных).
ALTER TABLE "chat_messages" ADD COLUMN "attachments" JSONB;
