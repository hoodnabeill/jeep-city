ALTER TABLE "pings" ADD COLUMN "ref_id" uuid;--> statement-breakpoint
ALTER TABLE "pings" ADD COLUMN "answer" text;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "instapay_number" text;--> statement-breakpoint
CREATE INDEX "pings_ref_ix" ON "pings" USING btree ("ref_id");