-- =============================================================================
-- Link tests (incl. final exams) to their course; one result per test
-- =============================================================================
-- Problems this fixes:
--   * Final exams were created with no module_id and no course_id, so they
--     belonged to nothing: they couldn't be listed under a course, and the
--     summary page's "Back to course" / "Retake" did nothing.
--   * In some schema variants tests.module_id and test_results.module_id are
--     NOT NULL, which makes creating or submitting any exam fail.
--   * is_exam is written by the server but missing from the migrations.
--   * In one schema variant test_results.course_id is NOT NULL but the server
--     never wrote it, so every submission would fail there.
--   * Submitting a test twice inserted two test_results rows, after which the
--     summary page (which expects exactly one) failed to load.
--
-- Safe to run more than once.
-- =============================================================================

-- 1. tests: course_id + is_exam; module_id optional (exams span a whole course)

ALTER TABLE public.tests
  ADD COLUMN IF NOT EXISTS course_id UUID REFERENCES public.courses(id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS is_exam   BOOLEAN NOT NULL DEFAULT false;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns
             WHERE table_schema = 'public' AND table_name = 'tests'
               AND column_name = 'module_id' AND is_nullable = 'NO') THEN
    ALTER TABLE public.tests ALTER COLUMN module_id DROP NOT NULL;
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.columns
             WHERE table_schema = 'public' AND table_name = 'test_results'
               AND column_name = 'module_id' AND is_nullable = 'NO') THEN
    ALTER TABLE public.test_results ALTER COLUMN module_id DROP NOT NULL;
  END IF;
END $$;

-- Backfill course_id for existing module tests
UPDATE public.tests t
SET course_id = m.course_id
FROM public.modules m
WHERE t.module_id = m.id
  AND t.course_id IS NULL;

-- test_results carries the course too, so a course's attempts (module tests and
-- exams alike) can be listed without a join. Some schema variants already have
-- it (as NOT NULL); the server now always writes it.
ALTER TABLE public.test_results
  ADD COLUMN IF NOT EXISTS course_id UUID REFERENCES public.courses(id) ON DELETE CASCADE;

UPDATE public.test_results r
SET course_id = t.course_id
FROM public.tests t
WHERE r.test_id = t.id
  AND r.course_id IS NULL
  AND t.course_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_tests_course_id ON public.tests(course_id);
CREATE INDEX IF NOT EXISTS idx_test_results_course_id ON public.test_results(course_id);
CREATE INDEX IF NOT EXISTS idx_tests_course_exam ON public.tests(course_id) WHERE is_exam;

-- Existing exams (created before this migration) have no course link and can't
-- be recovered; they stay reachable by their own URL only.

-- 2. One result per test --------------------------------------------------------
-- Duplicates can only come from the same test being submitted twice. Keep the
-- first submission; the later rows are exact re-submissions of the same test.
-- Ordered by ctid (insertion order for never-updated rows) because the
-- timestamp column is created_at, completed_at or answered_at depending on
-- which schema file the database was built from.

DO $$
DECLARE
  removed_results INTEGER := 0;
  removed_answers INTEGER := 0;
BEGIN
  WITH ranked AS (
    SELECT id, ROW_NUMBER() OVER (PARTITION BY test_id ORDER BY ctid) AS rn
    FROM public.test_results
  )
  DELETE FROM public.test_results tr USING ranked r
  WHERE tr.id = r.id AND r.rn > 1;
  GET DIAGNOSTICS removed_results = ROW_COUNT;

  IF to_regclass('public.user_answers') IS NOT NULL THEN
    WITH ranked AS (
      SELECT id, ROW_NUMBER() OVER (PARTITION BY test_id, question_id, user_id ORDER BY ctid) AS rn
      FROM public.user_answers
    )
    DELETE FROM public.user_answers ua USING ranked r
    WHERE ua.id = r.id AND r.rn > 1;
    GET DIAGNOSTICS removed_answers = ROW_COUNT;
  END IF;

  RAISE NOTICE 'Removed % duplicate test_results row(s) and % duplicate user_answers row(s)',
    removed_results, removed_answers;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS uq_test_results_test_id ON public.test_results(test_id);
