-- =============================================================================
-- AI usage log: what every AI call costs, per user and per feature
-- =============================================================================
-- One row per call to an AI provider (text generation and OCR), written by the
-- server. Two costs are kept:
--   cost_usd       what was actually paid (0 on a free tier; OpenRouter reports
--                  the exact amount)
--   list_cost_usd  what the same call costs at paid list prices, even when a
--                  free tier served it: the number to price a paid plan against
--
-- Read it through the views at the bottom (Supabase → Table Editor, or the `u`
-- shortcut in the server console). Server-only: no client access.
-- Safe to run more than once.
-- =============================================================================

CREATE TABLE IF NOT EXISTS public.ai_usage_log (
  id             BIGSERIAL PRIMARY KEY,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  -- Kept (as NULL) when the user is deleted, so totals stay correct
  user_id        UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  -- course_creation, test_generation, exam_generation, analysis, formatting, ocr, …
  feature        TEXT NOT NULL,
  -- One user action (an HTTP request or a background job) can make several calls
  request_id     UUID,
  -- No foreign keys: the cost history outlives deleted courses and tests
  course_id      UUID,
  test_id        UUID,
  provider       TEXT NOT NULL,
  model          TEXT NOT NULL,
  input_tokens   INTEGER NOT NULL DEFAULT 0,
  output_tokens  INTEGER NOT NULL DEFAULT 0,
  cost_usd       NUMERIC(12, 8) NOT NULL DEFAULT 0,
  list_cost_usd  NUMERIC(12, 8),
  latency_ms     INTEGER,
  ok             BOOLEAN NOT NULL DEFAULT TRUE,
  error          TEXT
);

CREATE INDEX IF NOT EXISTS idx_ai_usage_user_time    ON public.ai_usage_log (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_ai_usage_time         ON public.ai_usage_log (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_ai_usage_feature_time ON public.ai_usage_log (feature, created_at DESC);

ALTER TABLE public.ai_usage_log ENABLE ROW LEVEL SECURITY;  -- no policies: server (service role) only
REVOKE ALL ON public.ai_usage_log FROM PUBLIC, anon, authenticated;
REVOKE ALL ON SEQUENCE public.ai_usage_log_id_seq FROM PUBLIC, anon, authenticated;

-- ─── Views ────────────────────────────────────────────────────────────────────

-- Per user: all-time and last 30 days
CREATE OR REPLACE VIEW public.usage_by_user WITH (security_invoker = true) AS
SELECT
  l.user_id,
  u.email,
  COUNT(*)                                                         AS calls,
  COUNT(*) FILTER (WHERE NOT l.ok)                                 AS failed_calls,
  COUNT(DISTINCT l.request_id)                                     AS actions,
  SUM(l.input_tokens)                                              AS input_tokens,
  SUM(l.output_tokens)                                             AS output_tokens,
  ROUND(SUM(l.cost_usd), 4)                                        AS cost_usd,
  ROUND(SUM(l.list_cost_usd), 4)                                   AS list_cost_usd,
  ROUND(SUM(l.cost_usd) FILTER (WHERE l.created_at > NOW() - INTERVAL '30 days'), 4)      AS cost_usd_30d,
  ROUND(SUM(l.list_cost_usd) FILTER (WHERE l.created_at > NOW() - INTERVAL '30 days'), 4) AS list_cost_usd_30d,
  MIN(l.created_at)                                                AS first_call,
  MAX(l.created_at)                                                AS last_call
FROM public.ai_usage_log l
LEFT JOIN auth.users u ON u.id = l.user_id
GROUP BY l.user_id, u.email;

-- Per feature: what one action costs on average (e.g. one course, one analysis)
CREATE OR REPLACE VIEW public.usage_by_feature WITH (security_invoker = true) AS
SELECT
  l.feature,
  COUNT(DISTINCT l.request_id)                                     AS actions,
  COUNT(*)                                                         AS calls,
  COUNT(*) FILTER (WHERE NOT l.ok)                                 AS failed_calls,
  ROUND(SUM(l.cost_usd), 4)                                        AS cost_usd,
  ROUND(SUM(l.list_cost_usd), 4)                                   AS list_cost_usd,
  ROUND(SUM(l.list_cost_usd) / NULLIF(COUNT(DISTINCT l.request_id), 0), 6) AS list_cost_per_action,
  ROUND(AVG(l.latency_ms))                                         AS avg_latency_ms
FROM public.ai_usage_log l
GROUP BY l.feature;

-- Per day, feature and model
CREATE OR REPLACE VIEW public.usage_daily WITH (security_invoker = true) AS
SELECT
  date_trunc('day', l.created_at)::date                            AS day,
  l.feature,
  l.provider,
  l.model,
  COUNT(*)                                                         AS calls,
  COUNT(*) FILTER (WHERE NOT l.ok)                                 AS failed_calls,
  COUNT(DISTINCT l.user_id)                                        AS users,
  SUM(l.input_tokens)                                              AS input_tokens,
  SUM(l.output_tokens)                                             AS output_tokens,
  ROUND(SUM(l.cost_usd), 4)                                        AS cost_usd,
  ROUND(SUM(l.list_cost_usd), 4)                                   AS list_cost_usd
FROM public.ai_usage_log l
GROUP BY 1, 2, 3, 4;

REVOKE ALL ON public.usage_by_user, public.usage_by_feature, public.usage_daily FROM PUBLIC, anon, authenticated;
