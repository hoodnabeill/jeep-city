ALTER TYPE "public"."line_category" ADD VALUE 'service';--> statement-breakpoint
ALTER TABLE "doc_lines" ADD COLUMN "customer_supplied" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "expense_categories" ADD COLUMN "outside" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "expenses" ADD COLUMN "work_order_id" uuid;--> statement-breakpoint
ALTER TABLE "expenses" ADD COLUMN "supplier" text;--> statement-breakpoint
ALTER TABLE "expenses" ADD COLUMN "payment_method_id" text;--> statement-breakpoint
ALTER TABLE "expenses" ADD COLUMN "bill_line_id" uuid;--> statement-breakpoint
ALTER TABLE "items" ADD COLUMN "is_service" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "staff_entries" ADD COLUMN "approved_by" uuid;--> statement-breakpoint
ALTER TABLE "staff_entries" ADD COLUMN "payment_method_id" text;--> statement-breakpoint
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_work_order_id_work_orders_id_fk" FOREIGN KEY ("work_order_id") REFERENCES "public"."work_orders"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_payment_method_id_payment_methods_id_fk" FOREIGN KEY ("payment_method_id") REFERENCES "public"."payment_methods"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_bill_line_id_doc_lines_id_fk" FOREIGN KEY ("bill_line_id") REFERENCES "public"."doc_lines"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_entries" ADD CONSTRAINT "staff_entries_approved_by_users_id_fk" FOREIGN KEY ("approved_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_entries" ADD CONSTRAINT "staff_entries_payment_method_id_payment_methods_id_fk" FOREIGN KEY ("payment_method_id") REFERENCES "public"."payment_methods"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
-- Phase K custom SQL below. The migrator runs every pending migration in one transaction, so nothing here may use the
-- new enum value 'service' (it is usable only after commit); the jsonb string "service" in settings is fine.
INSERT INTO payment_methods (id, label, needs_reference, is_credit, is_cash, sort) VALUES ('bank_transfer', 'تحويل بنكي', true, false, false, 6) ON CONFLICT DO NOTHING;--> statement-breakpoint
-- The four outside-the-shop expense categories. Skips one that already exists as outside and not archived.
INSERT INTO expense_categories (id, name, outside)
SELECT gen_random_uuid(), v.name, true FROM (VALUES ('شغل برا / خراطة'), ('أوبر ومواصلات'), ('أكل'), ('أخرى')) AS v(name)
WHERE NOT EXISTS (SELECT 1 FROM expense_categories c WHERE c.name = v.name AND c.outside AND c.archived_at IS NULL);--> statement-breakpoint
UPDATE items SET is_service = true WHERE type = 'labor' AND name_ar LIKE '%غسيل%';--> statement-breakpoint
UPDATE settings SET value = value || '["service"]'::jsonb WHERE key = 'discounts.categories' AND value ? 'labor' AND NOT value ? 'service';--> statement-breakpoint
-- Technician backfill: an employee file with a workshop job but no technician gets one, so it shows in the work-order
-- technician pickers. The 0012 trigger makes a second file for the new technician; delete it before linking, which
-- keeps employees_technician_uq happy.
DO $$
DECLARE e record; tid uuid;
BEGIN
  FOR e IN SELECT id, name, phone FROM employees
    WHERE archived_at IS NULL AND active AND technician_id IS NULL AND user_id IS NULL
      AND job ~ '(فني|مهندس|ميكانيك|كهربا|سمكر|دوكو|عفشة)'
  LOOP
    tid := gen_random_uuid();
    INSERT INTO technicians (id, name, phone, active) VALUES (tid, e.name, e.phone, true);
    DELETE FROM employees WHERE technician_id = tid AND id <> e.id;
    UPDATE employees SET technician_id = tid WHERE id = e.id;
  END LOOP;
END $$;
