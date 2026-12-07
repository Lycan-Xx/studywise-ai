-- =============================================================================
-- Unify profile data in public.user_profiles
-- =============================================================================
-- The sign-in page stored full_name + learning_goal in public.profiles, while
-- Settings and the server read and write public.user_profiles. A user's name
-- and goal therefore lived in one table and their preferences in another.
--
-- This migration makes user_profiles the single source of truth:
--   1. Ensures user_profiles exists with every column the app uses
--      (including the new learning_goal column).
--   2. Copies full_name / learning_goal / avatar_url from profiles, without
--      overwriting values already present in user_profiles (an email-prefix
--      placeholder name, as written by the signup trigger, counts as empty).
--
-- public.profiles is left in place (nothing is dropped). Once the new app
-- version is deployed nothing reads it, and it can be removed later.
--
-- Safe to run more than once, and on any of the schema variants in this repo.
-- =============================================================================

-- 1. Table + columns -----------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.user_profiles (
  id          UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  email       TEXT NOT NULL DEFAULT '',
  created_at  TIMESTAMPTZ DEFAULT NOW(),
  updated_at  TIMESTAMPTZ DEFAULT NOW()
);

ALTER TABLE public.user_profiles
  ADD COLUMN IF NOT EXISTS full_name                    TEXT,
  ADD COLUMN IF NOT EXISTS avatar_url                   TEXT,
  ADD COLUMN IF NOT EXISTS learning_goal                TEXT,
  ADD COLUMN IF NOT EXISTS default_question_type        TEXT DEFAULT 'mixed',
  ADD COLUMN IF NOT EXISTS default_difficulty           TEXT DEFAULT 'medium',
  ADD COLUMN IF NOT EXISTS default_questions_per_module INTEGER DEFAULT 10,
  ADD COLUMN IF NOT EXISTS theme                        TEXT DEFAULT 'system',
  ADD COLUMN IF NOT EXISTS created_at                   TIMESTAMPTZ DEFAULT NOW(),
  ADD COLUMN IF NOT EXISTS updated_at                   TIMESTAMPTZ DEFAULT NOW();

-- learning_goal values offered on the sign-in page
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'user_profiles_learning_goal_check'
      AND conrelid = 'public.user_profiles'::regclass
  ) THEN
    ALTER TABLE public.user_profiles
      ADD CONSTRAINT user_profiles_learning_goal_check
      CHECK (learning_goal IS NULL OR learning_goal IN ('student', 'teacher', 'other'));
  END IF;
END $$;

-- 2. Row-level security (server uses the service role; this protects direct client access)

ALTER TABLE public.user_profiles ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users can view own profile"   ON public.user_profiles;
DROP POLICY IF EXISTS "Users can update own profile" ON public.user_profiles;
DROP POLICY IF EXISTS "Users can insert own profile" ON public.user_profiles;

CREATE POLICY "Users can view own profile"
  ON public.user_profiles FOR SELECT USING (auth.uid() = id);
CREATE POLICY "Users can update own profile"
  ON public.user_profiles FOR UPDATE USING (auth.uid() = id);
CREATE POLICY "Users can insert own profile"
  ON public.user_profiles FOR INSERT WITH CHECK (auth.uid() = id);

-- 3. Backfill from the legacy profiles table -----------------------------------
-- Dynamic SQL, because profiles may not exist or may lack some columns.

DO $$
DECLARE
  has_goal   BOOLEAN;
  has_avatar BOOLEAN;
  copied     INTEGER;
BEGIN
  IF to_regclass('public.profiles') IS NULL THEN
    RAISE NOTICE 'public.profiles not found — nothing to backfill';
    RETURN;
  END IF;

  SELECT EXISTS (SELECT 1 FROM information_schema.columns
                 WHERE table_schema = 'public' AND table_name = 'profiles' AND column_name = 'learning_goal')
    INTO has_goal;
  SELECT EXISTS (SELECT 1 FROM information_schema.columns
                 WHERE table_schema = 'public' AND table_name = 'profiles' AND column_name = 'avatar_url')
    INTO has_avatar;

  EXECUTE format($sql$
    INSERT INTO public.user_profiles AS up (id, email, full_name, learning_goal, avatar_url)
    SELECT p.id,
           COALESCE(u.email, ''),
           p.full_name,
           %s,
           %s
    FROM public.profiles p
    JOIN auth.users u ON u.id = p.id
    ON CONFLICT (id) DO UPDATE SET
      -- The signup trigger fills full_name with the email prefix when Google
      -- gives no name; treat that placeholder as empty so the name the user
      -- typed during onboarding wins. A name set in Settings is kept.
      full_name     = CASE
                        WHEN up.full_name IS NULL OR btrim(up.full_name) = ''
                          OR up.full_name = split_part(EXCLUDED.email, '@', 1)
                        THEN COALESCE(NULLIF(btrim(EXCLUDED.full_name), ''), up.full_name)
                        ELSE up.full_name
                      END,
      learning_goal = COALESCE(up.learning_goal, EXCLUDED.learning_goal),
      avatar_url    = COALESCE(up.avatar_url,    EXCLUDED.avatar_url)
  $sql$,
    CASE WHEN has_goal
         THEN $g$CASE WHEN p.learning_goal IN ('student', 'teacher', 'other') THEN p.learning_goal END$g$
         ELSE 'NULL::text' END,
    CASE WHEN has_avatar THEN 'p.avatar_url' ELSE 'NULL::text' END
  );

  GET DIAGNOSTICS copied = ROW_COUNT;
  RAISE NOTICE 'Backfilled % profile row(s) into user_profiles', copied;
END $$;
