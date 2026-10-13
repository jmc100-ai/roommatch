-- Lock public tables so the anon key cannot read, write, or truncate them.
--
-- The Express app and indexers use the service_role key, which bypasses RLS.
-- The browser never queries PostgREST. Tables previously had RLS off plus
-- broad grants, which is the Supabase "rls_disabled_in_public" critical alert.
--
-- RLS does not apply to TRUNCATE, so anon/authenticated table privileges are
-- revoked as well. No policies are added: default deny for anon/authenticated.

DO $$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT c.relname
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relkind = 'r'
      AND NOT c.relrowsecurity
  LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', r.relname);
  END LOOP;
END $$;

-- USING (true) policies would keep these tables world-readable after RLS is on.
DROP POLICY IF EXISTS public_read ON public.hotels_cache;
DROP POLICY IF EXISTS public_read ON public.indexed_cities;
DROP POLICY IF EXISTS public_read ON public.room_embeddings;

DO $$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT c.relname
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relkind = 'r'
  LOOP
    EXECUTE format(
      'REVOKE ALL ON TABLE public.%I FROM anon, authenticated, PUBLIC',
      r.relname
    );
    EXECUTE format(
      'GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.%I TO service_role',
      r.relname
    );
  END LOOP;
END $$;

DO $$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT c.relname
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relkind = 'S'
  LOOP
    EXECUTE format(
      'REVOKE ALL ON SEQUENCE public.%I FROM anon, authenticated, PUBLIC',
      r.relname
    );
    EXECUTE format(
      'GRANT USAGE, SELECT ON SEQUENCE public.%I TO service_role',
      r.relname
    );
  END LOOP;
END $$;

-- SECURITY DEFINER functions bypass RLS. PUBLIC has EXECUTE by default,
-- which includes anon. Keep them callable only by service_role.
DO $$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.prosecdef
      AND NOT EXISTS (
        SELECT 1
        FROM pg_depend d
        JOIN pg_extension e ON e.oid = d.refobjid
        WHERE d.objid = p.oid
          AND d.deptype = 'e'
      )
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', r.sig);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', r.sig);
  END LOOP;
END $$;
