-- price.view: keep selling prices visible for users with a saved custom permission list
UPDATE "users" SET "permissions" = "permissions" || '["price.view"]'::jsonb
WHERE "permissions" IS NOT NULL AND "permissions" ? 'item.view' AND NOT ("permissions" ? 'price.view');
