# OCR benchmark

1. Put page images in `samples/<category>/` (`typed-scan`, `typed-photo`,
   `handwritten-neat`, `handwritten-messy`, `mixed`), resized to about 1600px on
   the long side, which is what the app sends.
2. For each `page.jpg`, optionally add `page.txt` with the exact text, to get
   accuracy scores.
3. Run `npx tsx scripts/ocr-benchmark/run.mts` from the repo root.
4. Read `results/<run>/report.md`, and the raw outputs under `results/<run>/outputs/`.

`samples/` and `results/` are git-ignored. Full method: `docs/ocr-plan.md`.
