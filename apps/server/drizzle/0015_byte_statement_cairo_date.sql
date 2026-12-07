-- Byte statements were dated with the UTC day of the work order; use the Cairo day like every other statement.
UPDATE statements SET statement_date = to_char(created_at at time zone 'Africa/Cairo', 'YYYY-MM-DD')
WHERE kind = 'byte' AND statement_date <> to_char(created_at at time zone 'Africa/Cairo', 'YYYY-MM-DD');
