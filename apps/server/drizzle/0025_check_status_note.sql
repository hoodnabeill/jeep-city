-- Two more statuses for a condition check: note (ملاحظة, information only) and attention (يحتاج متابعة).
-- The type is rebuilt instead of ADD VALUE so the old body/paint/papers findings, which were saved as 'watch' and shown
-- as «ملاحظة», become real notes in this same migration (a value added with ADD VALUE can't be used in its transaction).
CREATE TYPE "public"."check_status_new" AS ENUM('good', 'note', 'attention', 'watch', 'urgent', 'unchecked');--> statement-breakpoint
ALTER TABLE "condition_items" ALTER COLUMN "status" TYPE "public"."check_status_new" USING (CASE WHEN "status" = 'watch' AND "system" ~ '(الجسم|الدهان|العداد|الأوراق)' THEN 'note' ELSE "status"::text END)::"public"."check_status_new";--> statement-breakpoint
DROP TYPE "public"."check_status";--> statement-breakpoint
ALTER TYPE "public"."check_status_new" RENAME TO "check_status";
