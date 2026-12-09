CREATE TABLE "attendance" (
	"id" uuid PRIMARY KEY NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"device_id" text,
	"server_seq" bigint DEFAULT nextval('change_seq') NOT NULL,
	"employee_id" uuid NOT NULL,
	"day" text NOT NULL,
	"check_in" timestamp with time zone,
	"check_out" timestamp with time zone,
	"note" text,
	"source" text DEFAULT 'manual' NOT NULL
);
--> statement-breakpoint
ALTER TABLE "purchases" ADD COLUMN "paid_pt" bigint;--> statement-breakpoint
ALTER TABLE "purchases" ADD COLUMN "due_date" text;--> statement-breakpoint
ALTER TABLE "purchases" ADD COLUMN "note" text;--> statement-breakpoint
ALTER TABLE "statements" ADD COLUMN "buyer_name" text;--> statement-breakpoint
ALTER TABLE "statements" ADD COLUMN "buyer_mobile" text;--> statement-breakpoint
ALTER TABLE "supplier_ledger" ADD COLUMN "method_id" text;--> statement-breakpoint
ALTER TABLE "supplier_ledger" ADD COLUMN "reference" text;--> statement-breakpoint
ALTER TABLE "supplier_ledger" ADD COLUMN "note" text;--> statement-breakpoint
ALTER TABLE "supplier_ledger" ADD COLUMN "from_cash" boolean;--> statement-breakpoint
ALTER TABLE "supplier_ledger" ADD COLUMN "paid_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "suppliers" ADD COLUMN "payment_method_id" text;--> statement-breakpoint
ALTER TABLE "suppliers" ADD COLUMN "payment_details" text;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "price_history_limit" integer;--> statement-breakpoint
ALTER TABLE "attendance" ADD CONSTRAINT "attendance_employee_id_employees_id_fk" FOREIGN KEY ("employee_id") REFERENCES "public"."employees"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "attendance_employee_day_uq" ON "attendance" USING btree ("employee_id","day");--> statement-breakpoint
CREATE INDEX "attendance_day_ix" ON "attendance" USING btree ("day");--> statement-breakpoint
ALTER TABLE "supplier_ledger" ADD CONSTRAINT "supplier_ledger_method_id_payment_methods_id_fk" FOREIGN KEY ("method_id") REFERENCES "public"."payment_methods"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "suppliers" ADD CONSTRAINT "suppliers_payment_method_id_payment_methods_id_fk" FOREIGN KEY ("payment_method_id") REFERENCES "public"."payment_methods"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
-- Phase L custom SQL below.
CREATE TRIGGER attendance_seq_trg BEFORE UPDATE ON attendance FOR EACH ROW EXECUTE FUNCTION bump_server_seq();--> statement-breakpoint
-- Old prices: engineers (not owners) start at 0 saved statements with prices; admins keep all (null).
UPDATE users SET price_history_limit = 0 WHERE role = 'engineer' AND NOT is_owner AND price_history_limit IS NULL;--> statement-breakpoint
-- Direct sale to a counter buyer hangs on this one hidden (archived) customer; the buyer's name and mobile go on the statement.
INSERT INTO customers (id, name, name_key, archived_at) VALUES ('00000000-0000-7000-8000-00000000c0de', 'عميل كاونتر', 'عميلكاونتر', now()) ON CONFLICT DO NOTHING;--> statement-breakpoint
-- Old supplier invoices (from before the system) get their own number series.
INSERT INTO number_series (series, next_value) VALUES ('purchase_old', 1) ON CONFLICT DO NOTHING;
