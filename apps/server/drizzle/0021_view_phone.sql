-- «يشوف أرقام تليفونات العملاء» is a new switch: everyone with their own list of switches keeps seeing numbers, as before.
UPDATE "users" SET "permissions" = "permissions" || '["customer.viewPhone"]'::jsonb, "updated_at" = now() WHERE "permissions" IS NOT NULL AND NOT ("permissions" ? 'customer.viewPhone');
