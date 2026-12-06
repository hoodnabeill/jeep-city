ALTER TABLE "stock_counts" ADD COLUMN "scope" text DEFAULT 'free' NOT NULL;--> statement-breakpoint
ALTER TABLE "stock_counts" ADD COLUMN "scope_value" text;