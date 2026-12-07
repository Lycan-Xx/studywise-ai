-- =============================================================================
-- Readable modules and a personalised test analysis
-- =============================================================================
-- modules
--   formatted_content  the module as clean Markdown (headings, short
--                      paragraphs, lists), written by the formatting step. The
--                      original `content` is kept unchanged: questions are
--                      generated from it and their source quotes point into it.
--   key_points         3–5 one-line takeaways shown above the module
--   format_status      pending → done | failed (NULL: not formatted yet; the
--                      reader shows a tidied version of `content` meanwhile)
--
-- test_results
--   insights           the structured analysis (mistakes explained, patterns,
--                      next steps); the older insights_text / weak_areas /
--                      strong_areas / recommendations columns are still written
--   insights_status    pending → ready | failed; the analysis starts right
--                      after submitting, and the summary page waits on this
--
-- user_answers
--   flagged            the student marked the question "unsure" during the test
--   (time_spent_seconds now holds the real time per question, not an average)
--
-- Safe to run more than once.
-- =============================================================================

ALTER TABLE public.modules
  ADD COLUMN IF NOT EXISTS formatted_content TEXT,
  ADD COLUMN IF NOT EXISTS key_points        JSONB,
  ADD COLUMN IF NOT EXISTS format_status     TEXT,
  ADD COLUMN IF NOT EXISTS formatted_at      TIMESTAMPTZ;

ALTER TABLE public.test_results
  ADD COLUMN IF NOT EXISTS insights        JSONB,
  ADD COLUMN IF NOT EXISTS insights_status TEXT;

ALTER TABLE public.user_answers
  ADD COLUMN IF NOT EXISTS flagged BOOLEAN NOT NULL DEFAULT FALSE;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'modules_format_status_check') THEN
    ALTER TABLE public.modules
      ADD CONSTRAINT modules_format_status_check
      CHECK (format_status IS NULL OR format_status IN ('pending', 'done', 'failed'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'test_results_insights_status_check') THEN
    ALTER TABLE public.test_results
      ADD CONSTRAINT test_results_insights_status_check
      CHECK (insights_status IS NULL OR insights_status IN ('pending', 'ready', 'failed'));
  END IF;
END $$;

-- Results that already have the older analysis count as ready
UPDATE public.test_results
SET insights_status = 'ready'
WHERE insights_status IS NULL AND insights_text IS NOT NULL;
