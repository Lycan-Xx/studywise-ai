# StudyWise AI: guide for coding agents

This file is the single source of context for AI coding agents (Claude Code
reads it through `CLAUDE.md`; Kilo Code, Codex, Cursor and others read it
directly). Keep it current: when you finish or change direction on a piece of
work, update the "Active work" section in the same commit.

## What the app does

Students upload study material (PDF, Word, text, Markdown, scanned pages or
photos of notes). The app turns it into a course of modules, generates tests
and exams from each module, grades them, and explains mistakes with a
personal AI analysis. Target users include Nigerian university students, often
on slow or expensive mobile data, so **bandwidth and reliability matter**.

## Active work

### Branch `feat/ocr-benchmark`: choose the OCR models (paused, waiting on sample pages)

**Target:** pick the best-value OCR model for each kind of page (typed scans,
phone photos of handouts, neat and messy handwriting, diagrams/formulae), plus
a paid fallback for when Google's free tier runs out. Then set them as
`OCR_MODELS` / `OCR_MODELS_HANDWRITTEN` and as `DEFAULT_OCR_MODELS` in
`server/services/ocr/OcrService.ts`. This is phase 1–2 of
`docs/ocr-plan.md`; the page pipeline (phase 3) is already in `main`.

**State:** the benchmark tooling is finished and smoke-tested on synthetic
pages; it is waiting for the owner to supply ~20 real pages. Full status,
findings and the step-by-step plan to finish: **`docs/ocr-plan.md`, section
"Status and handoff"**. Read that before touching this branch.

**Don't:** commit sample pages or results (`benchmark/samples/`,
`benchmark/results/` are git-ignored: copyrighted handouts and personal notes),
or change the default OCR models before the benchmark has run on real pages.

## Stack and layout

| Part | Tech | Where | Deployed on |
|---|---|---|---|
| Client | React 18, Vite, TypeScript, Tailwind, shadcn/ui, wouter, Zustand, TanStack Query | `client/src/` | Netlify |
| Server | Express, TypeScript run with `tsx` (no compile step) | `server/` | Render (free plan: sleeps when idle) |
| Database, auth, realtime | Supabase (Postgres 17, RLS everywhere) | `supabase/migrations/` | Supabase, London (eu-west-2) |
| AI | Gemini (Google AI Studio), Groq, Cerebras, OpenRouter (paid) | `server/services/AIService.ts`, `server/services/ocr/` | — |

Key places:

- `server/routes.ts`: all API routes; `authMiddleware` validates the Supabase
  token (cached 5 min) and opens the per-request usage context.
- `server/controllers/`: Course, ModuleTest (tests, exams, submit), Results,
  Ingest (OCR pages), Usage.
- `server/services/AIService.ts`: multi-provider text generation with failover.
- `server/services/ocr/OcrService.ts`: one page image → Markdown text, with a
  model chain (`OCR_MODELS`).
- `server/services/formatting/ModuleFormatter.ts`: turns raw module text into
  clean Markdown (code tidy first, AI pass checked by a fidelity guard).
- `server/services/analysis/TestAnalysis.ts`: personal test analysis (facts
  computed in code, AI explains them).
- `server/lib/usage.ts` + `pricing.ts`: every AI call is logged to
  `ai_usage_log` with user, feature, tokens and cost.
- `client/src/services/apiService.ts`: every API call from the client.
- `client/src/lib/queries.ts`: React Query keys, hooks, and what to refresh
  after each change. `persistCache.ts`: cache saved in IndexedDB per user.
  `realtime.ts`: live updates over a private Supabase channel per user.
- `client/src/utils/pageExtractor.ts` + `services/ingestService.ts`: PDF/photo
  pages, text layer vs OCR.

## Commands

```bash
npm run dev:server        # API on :5000 (interactive console: press u for usage)
npm run dev:client        # Vite dev server
npm run build             # client build (what Netlify runs)
npx tsc -p config/tsconfig.json --noEmit   # type check
npx tsx scripts/ocr-benchmark/run.mts      # OCR benchmark (see docs/ocr-plan.md)
```

There is no automated test suite. The type check has **4 known errors** that
predate current work (`TestTakingOverlay.tsx` "lgsm", two in `module-test.tsx`,
one in `client/src/services/aiService.ts`); don't add new ones. Verify changes by
running the code: small scripts with `npx tsx --env-file=.env`, or the server
locally. Scripts that call AI should set `AI_USAGE_LOG=off` so they don't
pollute the usage log.

## Rules

**Secrets and privacy**

- Never print, log or paste API keys, service-role keys or connection strings;
  check them by status ("set" / "not set") only.
- Only `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`, `VITE_API_URL`,
  `VITE_SITE_URL` and `VITE_APP_NAME` may be `VITE_` variables: anything
  `VITE_` ends up in the public bundle, and `config/vite.config.ts` fails the
  build on others.
- User data stays behind RLS. New tables: enable RLS, revoke `anon` /
  `authenticated` unless the client really needs access.

**Database**

- Schema changes are new files in `supabase/migrations/` (timestamped). The
  owner applies them to the live database; don't apply them yourself without
  asking. Rehearse a migration first inside a transaction that is rolled back.
- Code that needs a new migration must still start without it:
  `server/lib/startupChecks.ts` lists migrations and reports missing ones.
  Deploy order is migration first, then code.

**Bandwidth (the users are on mobile data)**

- Don't send what the screen doesn't show (e.g. the course list leaves out
  `source_content`; modules send only `display_content`).
- Server data on the client goes through React Query (`lib/queries.ts`); after
  a change, refresh only what it affects.
- Prefer live updates (`lib/realtime.ts`) or ETag-revalidated requests over
  tight polling.

**Git**

- Branch from `main` and open every PR against `main`; never stack a PR on
  another feature branch (a stacked merge once missed `main` entirely).
- Commit or push only when the owner asks. No AI attribution lines in commits
  or PR descriptions.
- Never commit `supabase/.temp/`, `.kilo/`, `.env`, `benchmark/samples/` or
  `benchmark/results/`.
- Line endings are mixed (some files CRLF, some LF). Edit in place and keep
  each file's existing style; Git normalises on commit.

## More documentation

- `docs/ocr-plan.md`: OCR plan, benchmark method, and current status.
- `docs/ARCHITECTURE_ANALYSIS.md`, `docs/ARCHITECTURE_DIAGRAM.md`: older
  architecture notes (check against the code; some predate recent changes).
- `docs/SECURITY_AUDIT_2026-10-13.md`: security audit.
- `docs/supabase_and_OAuth_setup.md`, `docs/AI_PROVIDER_SETUP.md`: setup.
