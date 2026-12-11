-- The Telegram bot was removed in #29. Drop its tables and the user link column.
DROP TABLE IF EXISTS "telegram_tool_receipts";
DROP TABLE IF EXISTS "telegram_updates";
DROP TABLE IF EXISTS "telegram_messages";
DROP TABLE IF EXISTS "telegram_link_tokens";

-- Dropping the column also drops its unique index.
ALTER TABLE "users" DROP COLUMN IF EXISTS "telegram_chat_id";
