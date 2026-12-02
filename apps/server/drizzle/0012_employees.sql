CREATE TABLE "employees" (
	"id" uuid PRIMARY KEY NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"device_id" text,
	"server_seq" bigint DEFAULT nextval('change_seq') NOT NULL,
	"archived_at" timestamp with time zone,
	"name" text NOT NULL,
	"job" text,
	"phone" text,
	"hire_date" text,
	"base_salary_pt" bigint DEFAULT 0 NOT NULL,
	"notes" text,
	"active" boolean DEFAULT true NOT NULL,
	"technician_id" uuid,
	"user_id" uuid
);
--> statement-breakpoint
CREATE TABLE "salary_payments" (
	"id" uuid PRIMARY KEY NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"device_id" text,
	"server_seq" bigint DEFAULT nextval('change_seq') NOT NULL,
	"employee_id" uuid NOT NULL,
	"month" text NOT NULL,
	"base_pt" bigint NOT NULL,
	"bonus_pt" bigint NOT NULL,
	"deduction_pt" bigint NOT NULL,
	"advance_pt" bigint NOT NULL,
	"debt_pt" bigint NOT NULL,
	"net_pt" bigint NOT NULL,
	"paid_at" timestamp with time zone NOT NULL,
	"from_cash" boolean NOT NULL,
	"note" text,
	"reversal_of" uuid
);
--> statement-breakpoint
ALTER TABLE "bonuses" ADD COLUMN "employee_id" uuid;--> statement-breakpoint
ALTER TABLE "staff_entries" ADD COLUMN "employee_id" uuid;--> statement-breakpoint
ALTER TABLE "staff_entries" ADD COLUMN "salary_id" uuid;--> statement-breakpoint
ALTER TABLE "employees" ADD CONSTRAINT "employees_technician_id_technicians_id_fk" FOREIGN KEY ("technician_id") REFERENCES "public"."technicians"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "employees" ADD CONSTRAINT "employees_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "salary_payments" ADD CONSTRAINT "salary_payments_employee_id_employees_id_fk" FOREIGN KEY ("employee_id") REFERENCES "public"."employees"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "salary_payments" ADD CONSTRAINT "salary_payments_reversal_of_salary_payments_id_fk" FOREIGN KEY ("reversal_of") REFERENCES "public"."salary_payments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "employees_technician_uq" ON "employees" USING btree ("technician_id");--> statement-breakpoint
CREATE UNIQUE INDEX "employees_user_uq" ON "employees" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "salary_payments_employee_month_ix" ON "salary_payments" USING btree ("employee_id","month");--> statement-breakpoint
CREATE UNIQUE INDEX "salary_payments_reversal_uq" ON "salary_payments" USING btree ("reversal_of") WHERE reversal_of is not null;--> statement-breakpoint
ALTER TABLE "bonuses" ADD CONSTRAINT "bonuses_employee_id_employees_id_fk" FOREIGN KEY ("employee_id") REFERENCES "public"."employees"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_entries" ADD CONSTRAINT "staff_entries_employee_id_employees_id_fk" FOREIGN KEY ("employee_id") REFERENCES "public"."employees"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_entries" ADD CONSTRAINT "staff_entries_salary_id_salary_payments_id_fk" FOREIGN KEY ("salary_id") REFERENCES "public"."salary_payments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "staff_entries_employee_ix" ON "staff_entries" USING btree ("employee_id","at");--> statement-breakpoint
CREATE TRIGGER employees_seq_trg BEFORE UPDATE ON employees FOR EACH ROW EXECUTE FUNCTION bump_server_seq();
--> statement-breakpoint
-- Phase D: every user and technician gets a linked file (archived ones too, so their old entries match one).
INSERT INTO employees (id, name, job, user_id, active, archived_at)
SELECT gen_random_uuid(), display_name, CASE WHEN role = 'admin' THEN 'إدارة' ELSE 'مهندس' END, id, active, archived_at FROM users;
--> statement-breakpoint
INSERT INTO employees (id, name, job, phone, technician_id, active, archived_at)
SELECT gen_random_uuid(), name, 'فني', phone, id, active, archived_at FROM technicians;
--> statement-breakpoint
ALTER TABLE staff_entries DISABLE TRIGGER staff_entries_append_only;
--> statement-breakpoint
UPDATE staff_entries s SET employee_id = e.id FROM employees e WHERE e.user_id = s.user_id OR e.technician_id = s.technician_id;
--> statement-breakpoint
ALTER TABLE staff_entries ENABLE TRIGGER staff_entries_append_only;
--> statement-breakpoint
UPDATE bonuses b SET employee_id = e.id FROM employees e WHERE e.user_id = b.user_id OR e.technician_id = b.technician_id;
--> statement-breakpoint
CREATE TRIGGER bonuses_append_only BEFORE UPDATE OR DELETE ON bonuses FOR EACH ROW EXECUTE FUNCTION forbid_change();
--> statement-breakpoint
CREATE TRIGGER salary_payments_append_only BEFORE UPDATE OR DELETE ON salary_payments FOR EACH ROW EXECUTE FUNCTION forbid_change();
--> statement-breakpoint
-- A new user or technician gets its file, whichever path inserts it. The name is copied once.
CREATE OR REPLACE FUNCTION employee_for_new_person() RETURNS trigger AS $$
BEGIN
  IF TG_TABLE_NAME = 'users' THEN
    INSERT INTO employees (id, name, job, user_id, active, archived_at)
    VALUES (gen_random_uuid(), NEW.display_name, CASE WHEN NEW.role = 'admin' THEN 'إدارة' ELSE 'مهندس' END, NEW.id, NEW.active, NEW.archived_at)
    ON CONFLICT DO NOTHING;
  ELSE
    INSERT INTO employees (id, name, job, phone, technician_id, active, archived_at)
    VALUES (gen_random_uuid(), NEW.name, 'فني', NEW.phone, NEW.id, NEW.active, NEW.archived_at)
    ON CONFLICT DO NOTHING;
  END IF;
  RETURN NULL;
END $$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER users_employee_trg AFTER INSERT ON users FOR EACH ROW EXECUTE FUNCTION employee_for_new_person();
--> statement-breakpoint
CREATE TRIGGER technicians_employee_trg AFTER INSERT ON technicians FOR EACH ROW EXECUTE FUNCTION employee_for_new_person();
