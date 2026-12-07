-- =============================================================================
-- Lock down what the public (anon) key can reach
-- =============================================================================
-- The anon key is in the website's JavaScript by design; row-level security is
-- what keeps each user's data private. A database audit on 2026-12-07 found
-- objects that bypass row-level security and were open to that key:
--
--   * clean_user_data(p_user_id) deletes a user's courses, tests, results and
--     answers. It is SECURITY DEFINER (runs as its owner, ignoring row
--     security) and anon could call it through /rest/v1/rpc/clean_user_data,
--     so anyone with a user's id could wipe their data. Nothing in the app
--     calls it.
--   * get_course_progress / get_module_statistics take a user id and are
--     SECURITY DEFINER too: anyone could read anyone's scores. Only the server
--     (service role) calls get_module_statistics.
--   * The views course_performance, module_performance and user_statistics
--     ran with their owner's rights, so anon could read every user's course
--     titles, scores and user ids without signing in. Only the server reads
--     them.
--   * user_activity allowed INSERT for anyone (WITH CHECK (true)).
--   * Three functions left over from an unrelated banking schema
--     (accounts / transactions tables that don't exist here).
--
-- The server uses the service role, which keeps full access; the app's
-- behaviour does not change. Safe to run more than once.
-- =============================================================================

-- 1. Functions that take a user id: server only --------------------------------

DO $$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'public.clean_user_data(uuid)',
    'public.get_course_progress(uuid, uuid)',
    'public.get_module_statistics(uuid, uuid)'
  ] LOOP
    IF to_regprocedure(f) IS NOT NULL THEN
      EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC, anon, authenticated', f);
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f);
      -- SECURITY DEFINER functions must not resolve names through a
      -- caller-controlled search_path
      EXECUTE format('ALTER FUNCTION %s SET search_path = public, pg_temp', f);
    END IF;
  END LOOP;

  -- Signup trigger: not callable over the API (trigger functions can't be),
  -- but pin its search_path for the same reason.
  IF to_regprocedure('public.handle_new_user()') IS NOT NULL THEN
    ALTER FUNCTION public.handle_new_user() SET search_path = public, pg_temp;
  END IF;
END $$;

-- 2. Views: respect the caller's row security; no anonymous access -------------

DO $$
DECLARE
  v text;
BEGIN
  FOREACH v IN ARRAY ARRAY['public.course_performance', 'public.module_performance', 'public.user_statistics'] LOOP
    IF to_regclass(v) IS NOT NULL THEN
      EXECUTE format('ALTER VIEW %s SET (security_invoker = true)', v);
      EXECUTE format('REVOKE ALL ON %s FROM PUBLIC, anon', v);
    END IF;
  END LOOP;
END $$;

-- 3. user_activity: only signed-in users, only their own rows --------------------

DO $$
BEGIN
  IF to_regclass('public.user_activity') IS NOT NULL THEN
    DROP POLICY IF EXISTS "System can insert user activity" ON public.user_activity;
    DROP POLICY IF EXISTS "Users can insert own activity" ON public.user_activity;
    CREATE POLICY "Users can insert own activity"
      ON public.user_activity FOR INSERT TO authenticated
      WITH CHECK (auth.uid() = user_id);
  END IF;
END $$;

-- 4. Leftovers from an unrelated banking schema ---------------------------------
-- They reference tables that don't exist here, so they can only fail. (The
-- banking enum types are left alone: unused and harmless.)

DROP FUNCTION IF EXISTS public.create_user_account();
DROP FUNCTION IF EXISTS public.generate_account_number();
DROP FUNCTION IF EXISTS public.generate_transaction_reference();
