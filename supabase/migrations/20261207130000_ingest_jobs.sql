-- =============================================================================
-- Page-by-page ingestion of scanned / photographed / handwritten documents
-- =============================================================================
-- One ingest_job per uploaded document that needs OCR; one ingest_pages row
-- per page, written as soon as that page is read. Lets a long document survive
-- a dropped connection or a closed tab (re-uploading the same file resumes at
-- the first unfinished page) and keeps the raw OCR text, with its [?word] /
-- [illegible] markers, for the review screen.
--
-- Page images are never stored: only their text.
-- Safe to run more than once.
-- =============================================================================

CREATE TABLE IF NOT EXISTS public.ingest_jobs (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id          UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  filename         TEXT NOT NULL,
  -- Hash of name/size/modified time of the uploaded file(s), used to resume
  file_fingerprint TEXT NOT NULL,
  total_pages      INTEGER NOT NULL CHECK (total_pages > 0),
  handwritten      BOOLEAN NOT NULL DEFAULT false,
  status           TEXT NOT NULL DEFAULT 'processing'
                   CHECK (status IN ('processing', 'completed', 'cancelled')),
  course_id        UUID REFERENCES public.courses(id) ON DELETE SET NULL,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_ingest_jobs_resume
  ON public.ingest_jobs(user_id, file_fingerprint)
  WHERE status = 'processing';

CREATE TABLE IF NOT EXISTS public.ingest_pages (
  job_id          UUID NOT NULL REFERENCES public.ingest_jobs(id) ON DELETE CASCADE,
  page_number     INTEGER NOT NULL CHECK (page_number >= 1),
  -- text: the PDF page had a usable text layer; ocr: read from an image
  source          TEXT NOT NULL CHECK (source IN ('text', 'ocr')),
  status          TEXT NOT NULL CHECK (status IN ('done', 'failed')),
  text            TEXT NOT NULL DEFAULT '',
  model           TEXT,
  uncertain_count INTEGER NOT NULL DEFAULT 0,
  illegible_count INTEGER NOT NULL DEFAULT 0,
  attempts        INTEGER NOT NULL DEFAULT 1,
  error           TEXT,
  latency_ms      INTEGER,
  cost_usd        NUMERIC(10, 6),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (job_id, page_number)
);

-- Row-level security: the server uses the service role; this protects direct access
ALTER TABLE public.ingest_jobs  ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ingest_pages ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users manage own ingest jobs" ON public.ingest_jobs;
CREATE POLICY "Users manage own ingest jobs"
  ON public.ingest_jobs FOR ALL
  USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users manage own ingest pages" ON public.ingest_pages;
CREATE POLICY "Users manage own ingest pages"
  ON public.ingest_pages FOR ALL
  USING (EXISTS (SELECT 1 FROM public.ingest_jobs j WHERE j.id = job_id AND j.user_id = auth.uid()))
  WITH CHECK (EXISTS (SELECT 1 FROM public.ingest_jobs j WHERE j.id = job_id AND j.user_id = auth.uid()));

-- Courses made from photos: allow 'image' as a source file type
DO $$
DECLARE
  con RECORD;
BEGIN
  FOR con IN
    SELECT conname FROM pg_constraint
    WHERE conrelid = 'public.courses'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) ILIKE '%source_file_type%'
      AND pg_get_constraintdef(oid) NOT ILIKE '%image%'
  LOOP
    EXECUTE format('ALTER TABLE public.courses DROP CONSTRAINT %I', con.conname);
  END LOOP;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.courses'::regclass
      AND conname = 'courses_source_file_type_check'
  ) AND EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'courses' AND column_name = 'source_file_type'
  ) THEN
    ALTER TABLE public.courses
      ADD CONSTRAINT courses_source_file_type_check
      CHECK (source_file_type IN ('pdf', 'docx', 'txt', 'md', 'image'));
  END IF;
END $$;
