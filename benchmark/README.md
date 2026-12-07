# OCR benchmark

1. Put pages in `samples/<category>/` (`typed-scan`, `typed-photo`,
   `handwritten-neat`, `handwritten-messy`, `mixed`). Phone photos or PDFs, as
   they are: the benchmark prepares each page the way the app sends it.
2. Add the correct text of each page as `<page>.txt` next to it (for a PDF,
   `<file>-p<N>.txt`). To avoid typing it, draft it with a model and correct it:
   `npx tsx scripts/ocr-benchmark/run.mts --draft-truth openrouter:anthropic/claude-haiku-5.5`
   writes `<page>.draft.txt`; fix it against the page, then rename it to `.txt`.
3. Run `npx tsx scripts/ocr-benchmark/run.mts` from the repo root.
4. Read `results/<run>/report.md` (tables and the recommended models), the raw
   outputs under `results/<run>/outputs/`, and the exact images the models saw
   under `results/<run>/pages/`.

`samples/` and `results/` are git-ignored. Full method: `docs/ocr-plan.md`.
