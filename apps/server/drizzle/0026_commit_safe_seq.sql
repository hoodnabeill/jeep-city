-- A row's server_seq is taken only after its transaction has an id (xid). /sync/pull can then tell which numbers a
-- transaction still open may hold, and never moves a device's cursor past a row that commits a moment later (S6, C1).
CREATE OR REPLACE FUNCTION next_server_seq() RETURNS bigint AS $$
BEGIN
  PERFORM pg_current_xact_id();
  RETURN nextval('change_seq');
END $$ LANGUAGE plpgsql VOLATILE;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION bump_server_seq() RETURNS trigger AS $$
BEGIN
  NEW.server_seq := next_server_seq();
  RETURN NEW;
END $$ LANGUAGE plpgsql;
--> statement-breakpoint
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT c.table_name FROM information_schema.columns c JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name
           WHERE c.table_schema = 'public' AND c.column_name = 'server_seq' AND t.table_type = 'BASE TABLE' LOOP
    EXECUTE format('ALTER TABLE %I ALTER COLUMN server_seq SET DEFAULT next_server_seq()', r.table_name);
  END LOOP;
END $$;
