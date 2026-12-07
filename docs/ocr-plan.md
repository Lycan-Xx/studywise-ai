# Scanned & handwritten handouts — plan

Branch: `feat/ocr-pipeline`

Goal: a student can upload a scanned PDF, a photographed handout or handwritten
notes, and get the same course they would get from a typed PDF, with text
accurate enough that the generated questions are right.

## Phases

| # | Phase | Output | Status |
|---|-------|--------|--------|
| 1 | **Benchmark** candidate OCR models on real Nigerian handouts | `benchmark/results/<run>/report.md` | tooling ready and smoke-tested (Dec 2026); waiting on real sample pages |
| 2 | **Decide** which model(s) to use for typed scans and handwriting | `OCR_MODELS` setting + note below | waiting on 1 |
| 3 | **Page pipeline**: per-page extraction, OCR only where needed, progress, retries, resumable, 50-page cap | `ingest_jobs` / `ingest_pages` (migration `20261207130000`), `/api/ingest/*`, `pageExtractor.ts`, `ingestService.ts` | built (model-agnostic); needs an end-to-end test against Supabase |
| 4 | **Review screen**: page image beside its text, uncertain words highlighted, editable before the course is created | `/ingest/:jobId/review` | designed (below) |
| 5 | Tune: prompt per content type, image pre-processing, per-user daily page allowance | — | after 2 |


## Status and handoff (7 Dec 2026)

Branch `feat/ocr-benchmark` (from `main`), pushed; no PR yet.

**Target of this branch:** finish phases 1–2. Choose the OCR model for each
kind of page plus a paid fallback, set them in the app, and record the result
in section 2 below. Then open a PR to `main`.

### Done

- Benchmark tooling (`scripts/ocr-benchmark/run.mts`): 10 current candidates,
  photos and PDFs taken as they are and prepared exactly as the app sends them,
  `--draft-truth` to draft the correct text, free-tier rate limits retried,
  billed and list cost, worst-page error rate, and an automatic pick per
  category plus a paid fallback (decision rule in section 2).
- Smoke test on 4 synthetic pages: 9 of 10 candidates read them perfectly
  (too easy to separate the models); Gemini 3.8 Flash returned "quota
  exceeded" on our key.
- OCR fixes found by the smoke test, in `server/services/ocr/OcrService.ts`:
  Gemini 3+ thinking setting, GPT-5 reasoning fallback, formulae as plain text
  (the reader doesn't render LaTeX). These help the app now, independently of
  which model is chosen.
- `server/lib/pricing.ts` prices newer Gemini models; `AI_USAGE_LOG=off` keeps
  benchmark calls out of the usage log.

### Next steps

1. **Owner:** put ~20 real pages in `benchmark/samples/<category>/` (table in
   section 1). Photos or PDFs, as they are.
2. Draft the correct text:
   `npx tsx scripts/ocr-benchmark/run.mts --draft-truth openrouter:anthropic/claude-haiku-5.5`
3. **Owner:** correct each `<page>.draft.txt` against its page and rename it to
   `<page>.txt`. (Claude Haiku is also a candidate, so its own score is
   slightly flattered; check its drafts carefully.)
4. Run the benchmark: `npx tsx scripts/ocr-benchmark/run.mts`. Read
   `benchmark/results/<run>/report.md` and spot-check outputs against
   `pages/` for the top models, especially on messy handwriting.
5. Apply the picks:
   - `DEFAULT_OCR_MODELS` in `OcrService.ts` and `OCR_MODELS` in
     `.env.example`: free-tier pick first, paid fallback after it (always keep
     a paid fallback: a rate-limited free tier must slow OCR down, not fail it).
   - `OCR_MODELS_HANDWRITTEN` only if handwriting needs a different chain.
   - The owner sets the same values on Render.
6. Record the result in section 2 ("Result"): the per-category table from the
   report, the chosen chains, and why.
7. **Owner:** check the chosen Gemini model's free-tier daily request limit in
   Google AI Studio. It decides how many pages a day are read for free before
   the paid fallback takes over. Note it in section 2.
8. Type check, commit, open the PR to `main`.

### Open questions

- Google free-tier quotas per model are not visible through the API; they
  need checking in AI Studio (step 7).
- `mistral:mistral-ocr-latest` (dedicated OCR API) is not benchmarked: it needs
  `MISTRAL_API_KEY`. Worth adding if handwriting results are weak.
- Maths that needs LaTeX (fractions, integrals) is still shown as raw `$…$`
  text: rendering it (KaTeX) is a separate decision, since it adds weight to
  every page load.

### After this branch

Phase 3: test the page pipeline end to end against Supabase. Phase 4: the
review screen (section 4). Phase 5: tuning and a per-user daily page allowance
(the usage log in `ai_usage_log` now provides the data for it).

---

## 1. Benchmark

### Sample set (≈ 20 pages, kept out of git)

Put files in `benchmark/samples/<category>/`; the folder is git-ignored
because handouts are copyrighted and notes are personal.

| Category folder | What to include | Pages |
|---|---|---|
| `typed-scan` | Photocopied/scanned typed handouts (the usual lecturer handout) | 5 |
| `typed-photo` | Phone photos of typed handouts: angle, shadow, curl | 5 |
| `handwritten-neat` | Neat handwritten notes | 4 |
| `handwritten-messy` | Fast lecture notes, cursive, crossed-out words | 4 |
| `mixed` | Diagrams, tables, equations, chemical formulae | 2 |

Files can be phone photos (`.jpg`, `.png`, `.webp`) or PDFs, as they are: the
benchmark prepares every page exactly as the app sends it (JPEG, at most
1600 px on the long side). PDF pages that already have a text layer are
skipped, because the app reads those without OCR.

**Correct text.** Accuracy needs the correct text of each page, in
`<page>.txt` next to it (for a PDF, `<file>-p<N>.txt`). Rather than typing it,
let a strong model draft it and correct the draft:

```bash
npx tsx scripts/ocr-benchmark/run.mts --draft-truth openrouter:anthropic/claude-haiku-5.5
```

This writes `<page>.draft.txt` for every page without a `.txt`. Read each
draft against the page, fix every mistake, then rename it to `.txt`. The
drafting model gets a small head start on those pages, so draft with a model
you are not about to choose by default, or draft with two and compare.

### Candidates (Dec 2026)

| Id | Route | Why it's here |
|---|---|---|
| `gemini:gemini-2.5-flash` | Google AI Studio | The app's current default: the baseline |
| `gemini:gemini-3.5-flash-lite` | Google AI Studio | Newer, cheaper tier |
| `gemini:gemini-3.5-flash` | Google AI Studio | Newer Flash |
| `gemini:gemini-3.8-flash` | Google AI Studio | Newest Flash; on our key it returned "quota exceeded" (likely not in the free tier) and earlier "high demand" |
| `openrouter:google/gemini-2.5-flash-lite` | OpenRouter (paid) | The app's current paid fallback |
| `openrouter:qwen/qwen3-vl-30b-a3b-instruct` | OpenRouter (paid) | Qwen vision models are strong at OCR; independent second opinion |
| `openrouter:mistralai/mistral-small-2603` | OpenRouter (paid) | Mistral's vision model (no separate Mistral key needed) |
| `openrouter:anthropic/claude-haiku-5.5` | OpenRouter (paid) | Strong reader; good drafting model |
| `openrouter:openai/gpt-5-mini` | OpenRouter (paid) | Can't switch reasoning off; runs with minimal reasoning |
| `openrouter:deepseek/deepseek-v4.1-flash` | OpenRouter (paid) | Cheapest list price, but billed ~3.5× list in testing (routed to a pricier host) |

`mistral:mistral-ocr-latest` (Mistral's dedicated OCR API) can be added with
`--models` once `MISTRAL_API_KEY` is set.

All candidates cost under $1 per 1,000 pages, so cost barely separates them:
**accuracy, especially on handwriting, decides.**

### Measured

- **CER** (character error rate) and **WER** (word error rate) against the
  `.txt`, after normalising whitespace and case. Lower is better; < 2 % CER is
  excellent for print, < 8 % is good for handwriting.
- **Uncertain markers**: how often the model wrote `[?word]` / `[illegible]`
  instead of guessing (honesty matters more than a lucky guess).
- **Worst page** CER: one unusable page matters more than a good average.
- **Latency** per page and **cost** per 1,000 pages, both as billed (Google's
  free tier is $0) and at list price.

### Run

```bash
# 1. put files (+ .txt) in benchmark/samples/<category>/
# 2. keys come from .env (GEMINI_API_KEY, OPENROUTER_API_KEY; MISTRAL_API_KEY optional)
npx tsx scripts/ocr-benchmark/run.mts
# options: --models a,b  --concurrency 3  --limit 5  --samples DIR  --out DIR
```

Writes `benchmark/results/<timestamp>/report.md`: tables per category and the
recommended pick (see the decision rule), `outputs/<model>/<category>/<page>.txt`
for side-by-side reading, and `pages/` with exactly the images the models saw.
Free-tier rate limits are waited out and retried rather than counted as
failures. Benchmark calls are not written to the usage log.

### Smoke test (Dec 2026, synthetic pages)

Four generated pages with known text (a skewed, speckled typed handout, the same
page as an image-only PDF, and two pages in handwriting-style fonts on lined
paper) confirmed that every candidate runs end to end. Nine of ten read them
perfectly; Gemini 3.8 Flash hit "quota exceeded". The pages are too easy to
separate the models, so the decision needs the real sample set.

It also surfaced three fixes, now in `OcrService.ts`:

- Gemini 3+ rejects `thinkingBudget: 0`; it takes `thinkingLevel` ("minimal",
  or "low" where minimal isn't offered).
- OpenAI GPT-5 models can't switch reasoning off; the request retries with
  minimal reasoning.
- The prompt asked for formulae in LaTeX, but the course reader doesn't render
  LaTeX, so students would have seen `$\text{H2SO4}$`. Formulae and simple
  equations are now plain text; LaTeX is kept only for maths that can't be
  written that way.

## 2. Decision rule

1. For each category, take the cheapest model whose average CER is within
   1 point of the best model, among models that read every page. Cost is what
   was billed where known, else list price. Free-tier Gemini wins ties. The
   report applies this rule twice: overall, and among paid models for the
   fallback.
2. If handwriting needs a different model than print, keep two entries:
   `OCR_MODELS` (default chain) and `OCR_MODELS_HANDWRITTEN` (used when the
   student ticks "Handwritten notes" on upload).
3. Always keep a paid OpenRouter fallback after a free-tier model, so a
   rate-limited free tier slows OCR down instead of failing it.

Result: _fill in after the run_.

## 3. Page pipeline (built)

```
 Browser                                   Server                           DB
 ───────                                   ──────                           ──
 pick PDF / photos
 count pages ── > 50? ─▶ "Split this handout (max 50 pages)"
 POST /api/ingest/jobs {filename, pages}  ─▶ create job          ─▶ ingest_jobs
 for each page (3 at a time):
   text layer ≥ 40 chars? ── yes ─▶ PUT page {text}     ─▶ save           ─▶ ingest_pages
                          └─ no ──▶ render JPEG (≤1600px long side)
                                    PUT page {image}    ─▶ OCR (model chain) ─▶ ingest_pages
   failed? retry ×2 with back-off; still failing → page marked failed
 progress bar: "Reading page 14 of 40 · 3 pages need OCR"
 POST /api/ingest/jobs/:id/complete       ─▶ join pages in order ─▶ job: completed
 text + headings ─▶ existing course generation (unchanged)
```

Design choices:

- **The browser drives the loop; the server stores every page as it finishes.**
  Render's free instance sleeps when no requests arrive, so a server-side
  background worker would also stop if the student closed the tab. Driving
  from the browser keeps the server awake exactly while work is happening, and
  storing each page means a dropped connection or a closed tab loses nothing:
  re-opening the same file resumes at the first unfinished page.
- **Only image-only pages are OCR'd.** Many handouts mix typed pages and scans;
  typed pages cost nothing.
- **One page per OCR request.** Smaller requests fail and retry independently
  and stay within per-request limits; accuracy on handwriting is better with
  the whole image budget spent on one page.
- **Images are never stored**, only the extracted text. The review screen
  re-renders pages from the file in the browser.
- **Colour is kept** (no greyscale): students use red/blue ink for headings
  and corrections, and the size saving on JPEG is small.
- **Limits** (env, server-enforced, client mirrors them):
  `INGEST_MAX_PAGES=50`, `INGEST_MAX_IMAGE_BYTES=4MB` per page. The cap applies
  to documents that need OCR (scanned PDFs, photos); a PDF whose pages all have
  a text layer never reaches the server pipeline and has no page cap. The
  system has no other size assumptions, so raising the cap is a config change
  (`INGEST_MAX_PAGES` on the server, `MAX_SCANNED_PAGES` in
  `client/src/services/ingestService.ts`).
- **Upload formats:** PDF (typed, scanned or mixed) and single photos
  (JPG/PNG/WebP). The pipeline already accepts several photos as one document;
  only the upload UI for picking several photos is missing.
- **"These are handwritten notes"** checkbox on the dashboard selects the
  `OCR_MODELS_HANDWRITTEN` chain and the handwriting variant of the prompt.
- **Unreadable pages don't block the course:** a page that still fails after
  3 attempts is left out, and the student gets a note listing the pages.
  `[?word]` keeps the guess and `[illegible]` becomes `…` in the course text;
  the raw text with markers stays in `ingest_pages` for the review screen.
- **OCR prompt** asks for Markdown (`#` headings, lists, tables), verbatim text
  (no summarising or "fixing" the content), `[?word]` for a best guess and
  `[illegible]` for unreadable parts. Headings in the OCR text feed the module
  splitter the same way PDF headings do.

## 4. Review screen (to build after the benchmark)

Shown after OCR and before course creation, only when at least one page was
OCR'd. Route `/ingest/:jobId/review`.

```
┌──────────────────────────────────────────────────────────────────────────┐
│ ← Back   Check the text from "BIO 201 notes.pdf"     [Create course →]   │
│ 38 pages · 31 typed · 7 read by AI · 12 words to check                   │
├───────────────┬──────────────────────────────────┬───────────────────────┤
│ Pages         │  Page 14 image (zoom / rotate)   │  Text from page 14    │
│ ✓ 12          │ ┌──────────────────────────────┐ │ ## Mitochondria       │
│ ✓ 13          │ │  (scan of the page, pinch-   │ │ The mitochondria is   │
│ ● 14  3 words │ │   zoom, tap a highlighted    │ │ the site of [?aerobic]│
│ ✓ 15          │ │   word to jump there)        │ │ respiration…          │
│ ⚠ 16 failed   │ └──────────────────────────────┘ │ [illegible] ← tap to  │
│ …             │                                  │ type what it says     │
├───────────────┴──────────────────────────────────┴───────────────────────┤
│  ◀ Prev page          Next word to check (2 of 12) ▶        Retry page  │
└──────────────────────────────────────────────────────────────────────────┘
```

- **Left:** page list with status: ✓ fine · ● N words to check · ⚠ failed
  (with Retry). Typed pages are collapsed under "31 typed pages: no check
  needed".
- **Middle:** the page image, rendered in the browser from the original file;
  zoom and rotate. Tapping a highlighted word in the text scrolls the image to
  roughly that line (approximate, by line position).
- **Right:** the extracted text, editable. `[?word]` shows as an amber chip
  (tap: accept / edit); `[illegible]` shows as a red chip (tap: type it or
  delete it). Edits auto-save to `ingest_pages.text`.
- **Bottom:** "Next word to check" walks through every chip in order, so a
  student can clear 12 doubts in a minute without reading 38 pages.
- **Mobile:** image and text become two tabs ("Page" / "Text") with the chip
  navigator pinned at the bottom; the page list becomes a drawer.
- **Create course** is always available: unresolved `[?word]` keep the guess,
  `[illegible]` parts are dropped from the text sent to question generation, so
  no question is ever built on a word nobody could read.

## 5. Later

- Per-user daily OCR page allowance (protects the $8) — needs the usage
  metering branch.
- Client-side pre-processing for phone photos: auto-crop to the page,
  deskew, contrast boost.
- Equations/chemistry: ask for LaTeX in `$…$`; check rendering in the reader.
