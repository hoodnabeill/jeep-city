-- Phase J: the five fixed shop-cost categories. Skips a name that already exists and is not archived, so running it again adds nothing.
INSERT INTO expense_categories (id, name)
SELECT gen_random_uuid(), v.name FROM (VALUES ('إيجار'), ('كهربا'), ('مياه'), ('أكل'), ('مشروبات')) AS v(name)
WHERE NOT EXISTS (SELECT 1 FROM expense_categories c WHERE c.name = v.name AND c.archived_at IS NULL);
