-- Startup checks only. No grants or schema changes from the server.
-- $1 required table names. $2 operator-installed history indexes.
WITH scope AS (
  SELECT c.oid, c.relowner, c.relname, c.relkind, c.relrowsecurity
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'explorer' AND c.relname = ANY($1::text[])
),
paths AS (
  SELECT i.indrelid, c.relname
  FROM pg_index i JOIN pg_class c ON c.oid=i.indexrelid
  JOIN scope s ON s.oid=i.indrelid
  WHERE i.indisvalid AND i.indisready AND i.indpred IS NULL AND c.relname = ANY($2::text[])
)
SELECT
   current_setting('server_version_num')::int BETWEEN 160000 AND 169999
   AND current_setting('server_encoding') = 'UTF8'
   AND current_setting('client_encoding') = 'UTF8'
   AND current_setting('transaction_read_only') = 'on'
   AND current_setting('TimeZone') = 'UTC'
   AND current_setting('search_path') = 'pg_catalog'
   AND current_setting('statement_timeout') = '500ms'
   AND current_setting('lock_timeout') = '100ms'
   AND current_setting('idle_in_transaction_session_timeout') = '2s'
   AND NOT (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls)
   AND NOT has_database_privilege(current_database(), 'TEMP, CREATE')
   AND has_schema_privilege('explorer', 'USAGE')
   AND NOT has_schema_privilege('explorer', 'CREATE')
   AND NOT EXISTS (SELECT 1 FROM pg_auth_members WHERE member = r.oid)
   AND (SELECT count(*) FROM scope) = cardinality($1)
   AND (SELECT count(*) FROM paths) = cardinality($2)
   AND (SELECT bool_and(relowner <> r.oid AND relkind = 'r' AND NOT relrowsecurity
       AND has_table_privilege(s.oid, 'SELECT')
       AND NOT has_table_privilege(s.oid, 'INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
       AND NOT has_any_column_privilege(s.oid,'INSERT, UPDATE, REFERENCES')) FROM scope s)
     AS ready
FROM pg_roles r WHERE rolname = current_user;
