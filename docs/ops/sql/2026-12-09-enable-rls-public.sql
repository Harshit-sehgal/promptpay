-- Turn on row-level security for every table in the public schema.
--
-- Why: Supabase reported 65 public tables with RLS off. The anon and
-- authenticated roles hold table grants on them (455 on 2026-12-09), so anyone
-- with the project's anon key could read and write them through PostgREST
-- (https://<ref>.supabase.co/rest/v1/...).
--
-- What it touches: only the PostgREST path. The API reaches Postgres through
-- Supavisor as `postgres`, which has BYPASSRLS and owns every public table, so
-- Prisma reads and writes are unchanged. No code in apps/ or packages/ uses
-- supabase-js or the anon key. No policies are added, so anon/authenticated
-- get zero rows, which is the intent.
--
-- Not a Prisma migration on purpose: the API entrypoint runs
-- `prisma migrate deploy` on boot, which would apply it to production without
-- a review. Apply it by hand after owner approval, then fold it into a
-- migration so fresh databases get it too.
--
-- Reversible: `ALTER TABLE ... DISABLE ROW LEVEL SECURITY` per table.

DO $$
DECLARE t record;
BEGIN
  FOR t IN
    SELECT c.relname
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') AND NOT c.relrowsecurity
  LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t.relname);
  END LOOP;
END $$;

-- Check: expect 0.
SELECT count(*) AS public_tables_without_rls
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') AND NOT c.relrowsecurity;
