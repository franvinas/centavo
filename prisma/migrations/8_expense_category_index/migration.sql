-- Additive only. Counting a category's expenses (the categories list) and the
-- foreign-key check when a category is deleted filter on category_id alone,
-- which the (user_id, category_id) index cannot serve as a leading column.
-- CreateIndex
CREATE INDEX IF NOT EXISTS "expenses_category_id_idx" ON "expenses"("category_id");
