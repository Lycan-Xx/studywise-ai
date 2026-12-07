# Scanned & handwritten handouts — plan

Branch: `feat/ocr-pipeline`

Goal: a student can upload a scanned PDF, a photographed handout or handwritten
notes, and get the same course they would get from a typed PDF, with text
accurate enough that the generated questions are right.

## Phases

| # | Phase | Output | Status |
|---|-------|--------|--------|
| 1 | **Benchmark** candidate OCR models on real Nigerian handouts | `benchmark/results/<run>/report.md` | tooling ready |
| 2 | **Decide** which model(s) to use for typed scans and handwriting | `OCR_MODELS` setting + note below | waiting on 1 |
| 3 | **Page pipeline**: per-page extraction, OCR only where needed, progress, retries, resumable, 50-page cap | `ingest_jobs` / `ingest_pages` (migration `20261207130000`), `/api/ingest/*`, `pageExtractor.ts`, `ingestService.ts` | built (model-agnostic); needs an end-to-end test against Supabase |
| 4 | **Review screen**: page image beside its text, uncertain words highlighted, editable before the course is created | `/ingest/:jobId/review` | designed (below) |
| 5 | Tune: prompt per content type, image pre-processing, per-user daily page allowance | — | after 2 |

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

For each image `page1.jpg`, add `page1.txt` with the correct text, typed by
hand, so accuracy can be measured. Without a `.txt` the model outputs are still
saved side by side for eyeballing.

PDF pages: export them as images first (any PDF viewer, or
`pdftoppm -r 150 -jpeg file.pdf out`), because the pipeline sends images.

### Candidates

| Id | Model | Route | Why it's here |
|---|---|---|---|
| `gemini:gemini-2.5-flash-lite` | Gemini 2.5 Flash-Lite | Google AI Studio (free tier) | Cheapest; should be enough for clean print |
| `gemini:gemini-2.5-flash` | Gemini 2.5 Flash | Google AI Studio (free tier) | Stronger on handwriting |
| `openrouter:google/gemini-2.5-flash-lite` | same | OpenRouter (paid, your $8) | Same model when the free tier is exhausted |
| `openrouter:deepseek/deepseek-v4.1-flash` | DeepSeek V4.1 Flash | OpenRouter (paid) | Cheap vision model (Dec 2026); `google/gemini-2.5-flash` was withdrawn from OpenRouter |
| `openrouter:qwen/qwen2.5-vl-72b-instruct` | Qwen2.5-VL 72B | OpenRouter (paid) | Strong open vision model, independent second opinion |
| `mistral:mistral-ocr-latest` | Mistral OCR | Mistral API (needs `MISTRAL_API_KEY`) | Dedicated OCR model; strong handwriting claims |

Model ids on OpenRouter change; edit the list in `scripts/ocr-benchmark/run.mts`
or pass `--models`.

### Measured

- **CER** (character error rate) and **WER** (word error rate) against the
  `.txt`, after normalising whitespace and case. Lower is better; < 2 % CER is
  excellent for print, < 8 % is good for handwriting.
- **Uncertain markers**: how often the model wrote `[?word]` / `[illegible]`
  instead of guessing (honesty matters more than a lucky guess).
- **Latency** per page and **cost** per page (from the API's usage data).

### Run

```bash
# 1. put images (+ .txt) in benchmark/samples/<category>/
# 2. keys come from .env (GEMINI_API_KEY, OPENROUTER_API_KEY, MISTRAL_API_KEY optional)
npx tsx scripts/ocr-benchmark/run.mts
# options: --models gemini:gemini-2.5-flash,openrouter:google/gemini-2.5-flash-lite
#          --samples benchmark/samples --concurrency 2
```

Writes `benchmark/results/<timestamp>/report.md` (tables per category) and
`outputs/<model>/<category>/<page>.txt` for side-by-side reading. A 20-page run
across all candidates costs well under $0.10.

## 2. Decision rule

1. For each category, take the cheapest model whose average CER is within
   1 point of the best model. Free-tier Gemini wins ties.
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
