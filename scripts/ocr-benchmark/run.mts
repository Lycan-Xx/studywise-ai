/**
 * OCR benchmark: run sample pages through candidate models and compare accuracy,
 * honesty (uncertainty markers), speed and cost. See docs/ocr-plan.md.
 *
 *   npx tsx scripts/ocr-benchmark/run.mts [options]
 *
 *   --samples DIR       default benchmark/samples (<category>/<file>)
 *   --models a,b        model specs (provider:model); default: the candidates below
 *   --concurrency N     requests at a time (default 3)
 *   --limit N           only the first N pages (a quick check)
 *   --out DIR           default benchmark/results
 *   --draft-truth MODEL write <page>.draft.txt for pages without a correct
 *                       transcription, using MODEL, then stop. Correct the
 *                       draft against the page and rename it to <page>.txt.
 *
 * Samples: phone photos (.jpg/.jpeg/.png/.webp) or PDFs. Every page is prepared
 * exactly as the app sends it: JPEG, at most 1600 px on the long side. PDF pages
 * that already have a text layer are skipped (the app doesn't OCR them).
 * A page's correct text goes in <page>.txt next to it; for PDFs the page is
 * named <file>-p<N>.
 */
import "dotenv/config";
// Benchmark calls are not app usage: keep them out of the usage log
process.env.AI_USAGE_LOG = "off";

import { readdirSync, readFileSync, mkdirSync, writeFileSync, existsSync, statSync } from "node:fs";
import { join, extname, basename, resolve } from "node:path";
import { createCanvas, loadImage } from "@napi-rs/canvas";

const { ocrWithModel } = await import("../../server/services/ocr/OcrService.ts");
const { listCost, refreshPrices } = await import("../../server/lib/pricing.ts");
type OcrResult = Awaited<ReturnType<typeof ocrWithModel>>;

// ─── Options ────────────────────────────────────────────────────────────────

/**
 * Candidates (Dec 2026). Google models via GEMINI_API_KEY may be inside the
 * free tier; the rest go through OpenRouter (paid, cost reported per call).
 */
const DEFAULT_MODELS = [
  // Google AI Studio
  "gemini:gemini-2.5-flash", // the app's current default: the baseline
  "gemini:gemini-3.5-flash-lite",
  "gemini:gemini-3.5-flash",
  "gemini:gemini-3.8-flash", // newest; was overloaded in the first test runs
  // OpenRouter
  "openrouter:google/gemini-2.5-flash-lite", // the app's current paid fallback
  "openrouter:qwen/qwen3-vl-30b-a3b-instruct",
  "openrouter:mistralai/mistral-small-2603",
  "openrouter:anthropic/claude-haiku-5.5",
  "openrouter:openai/gpt-5-mini",
  "openrouter:deepseek/deepseek-v4.1-flash",
];

function arg(name: string, fallback: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

const samplesDir = resolve(arg("samples", "benchmark/samples"));
const outRoot = resolve(arg("out", "benchmark/results"));
const concurrency = Math.max(1, Number(arg("concurrency", "3")));
const limit = Number(arg("limit", "0")) || Infinity;
const draftModel = arg("draft-truth", "");
let models = draftModel ? [draftModel] : arg("models", DEFAULT_MODELS.join(",")).split(",").map((s) => s.trim()).filter(Boolean);

// Skip providers whose key is missing instead of failing every page
const keyFor: Record<string, string> = { gemini: "GEMINI_API_KEY", openrouter: "OPENROUTER_API_KEY", mistral: "MISTRAL_API_KEY" };
const skipped = models.filter((m) => !process.env[keyFor[m.split(":")[0]]]);
models = models.filter((m) => !skipped.includes(m));
if (skipped.length) console.log(`Skipping (no API key): ${skipped.join(", ")}`);
if (!models.length) throw new Error("No models to run: set GEMINI_API_KEY / OPENROUTER_API_KEY / MISTRAL_API_KEY");

// ─── Preparing pages the way the app does ───────────────────────────────────

/** Same values as client/src/utils/pageExtractor.ts */
const RENDER_LONG_SIDE = 1600;
const JPEG_QUALITY = 82;
const MIN_TEXT_LAYER_CHARS = 40;

interface Sample {
  category: string;
  name: string;
  /** Where the correct text is (or would be) */
  truthPath: string;
  truth?: string;
  jpeg: Buffer;
  width: number;
  height: number;
}

async function toJpeg(source: { width: number; height: number; draw: (ctx: any, w: number, h: number) => void | Promise<void> }) {
  const scale = Math.min(1, RENDER_LONG_SIDE / Math.max(source.width, source.height));
  const w = Math.max(1, Math.round(source.width * scale));
  const h = Math.max(1, Math.round(source.height * scale));
  const canvas = createCanvas(w, h);
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#fff"; // PDFs and transparent PNGs on white, as in the browser
  ctx.fillRect(0, 0, w, h);
  await source.draw(ctx, w, h);
  return { jpeg: await canvas.encode("jpeg", JPEG_QUALITY), width: w, height: h };
}

async function preparePhoto(path: string) {
  const img = await loadImage(readFileSync(path));
  return toJpeg({ width: img.width, height: img.height, draw: (ctx, w, h) => ctx.drawImage(img, 0, 0, w, h) });
}

async function* preparePdf(path: string) {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const doc = await pdfjs.getDocument({ data: new Uint8Array(readFileSync(path)), disableFontFace: true, verbosity: 0 }).promise;
  try {
    for (let n = 1; n <= doc.numPages; n++) {
      const page = await doc.getPage(n);
      const content = await page.getTextContent();
      const text = content.items.map((it: any) => it.str ?? "").join(" ");
      if (text.replace(/\s/g, "").length >= MIN_TEXT_LAYER_CHARS) {
        yield { page: n, skipped: true as const };
        continue;
      }
      const base = page.getViewport({ scale: 1 });
      const scale = Math.min(4, RENDER_LONG_SIDE / Math.max(base.width, base.height));
      const viewport = page.getViewport({ scale });
      const image = await toJpeg({
        width: viewport.width,
        height: viewport.height,
        draw: async (ctx, w, h) => {
          await page.render({ canvasContext: ctx, viewport: page.getViewport({ scale: scale * (w / viewport.width) }), canvas: ctx.canvas } as any).promise;
        },
      });
      yield { page: n, skipped: false as const, ...image };
    }
  } finally {
    await doc.destroy();
  }
}

const PHOTO = new Set([".jpg", ".jpeg", ".png", ".webp"]);

async function loadSamples(): Promise<Sample[]> {
  if (!existsSync(samplesDir)) throw new Error(`No samples folder at ${samplesDir}. See docs/ocr-plan.md`);
  const samples: Sample[] = [];
  const add = (category: string, dir: string, name: string, img: { jpeg: Buffer; width: number; height: number }) => {
    const truthPath = join(dir, `${name}.txt`);
    samples.push({ category, name, truthPath, truth: existsSync(truthPath) ? readFileSync(truthPath, "utf8") : undefined, ...img });
  };
  for (const category of readdirSync(samplesDir).sort()) {
    const dir = join(samplesDir, category);
    if (!statSync(dir).isDirectory()) continue;
    for (const file of readdirSync(dir).sort()) {
      const ext = extname(file).toLowerCase();
      const name = basename(file, extname(file));
      const path = join(dir, file);
      if (PHOTO.has(ext)) {
        add(category, dir, name, await preparePhoto(path));
      } else if (ext === ".pdf") {
        let typed = 0;
        for await (const p of preparePdf(path)) {
          if ("jpeg" in p) add(category, dir, `${name}-p${p.page}`, p);
          else typed++;
        }
        if (typed) console.log(`${category}/${file}: ${typed} page(s) have a text layer and are skipped (the app reads those without OCR)`);
      }
    }
  }
  return samples.slice(0, limit);
}

// ─── Scoring ────────────────────────────────────────────────────────────────

/** Compare content, not formatting: drop Markdown syntax and resolve markers. */
export function normalise(text: string): string {
  return text
    .replace(/\[\?([^\]\n]+)\]/g, "$1") // best guess counts as the guess
    .replace(/\[illegible\]/gi, " ")
    .replace(/\[diagram:[^\]]*\]/gi, " ")
    // LaTeX wrapping is formatting: $\text{HCl}$ and HCl are the same content
    .replace(/\\(?:text|mathrm|mathbf|operatorname)\{([^}]*)\}/g, "$1")
    .replace(/\\(log|ln|sin|cos|tan|times|cdot)\b/g, (_, w) => (w === "times" || w === "cdot" ? "x" : w))
    .replace(/[_^]\{([^}]*)\}/g, "$1")
    .replace(/\\[,;! ]/g, " ")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/^\s*(?:[-*+]|\d+[.)])\s+/gm, "")
    .replace(/^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/gm, " ") // table separator rows
    .replace(/[|*_`>$\\]/g, " ")
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/[–—]/g, "-")
    .replace(/\s+/g, " ")
    // Removed markup can leave "HCl ," for "HCl,": spacing before punctuation isn't reading accuracy
    .replace(/ ([,.;:!?)])/g, "$1")
    .trim()
    .toLowerCase();
}

function levenshtein<T>(a: ArrayLike<T>, b: ArrayLike<T>): number {
  if (a.length === 0) return b.length;
  if (b.length === 0) return a.length;
  let prev = new Array(b.length + 1);
  let cur = new Array(b.length + 1);
  for (let j = 0; j <= b.length; j++) prev[j] = j;
  for (let i = 1; i <= a.length; i++) {
    cur[0] = i;
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    [prev, cur] = [cur, prev];
  }
  return prev[b.length];
}

function errorRates(output: string, truth: string) {
  const o = normalise(output);
  const t = normalise(truth);
  const ow = o.split(" ").filter(Boolean);
  const tw = t.split(" ").filter(Boolean);
  return {
    cer: t.length ? levenshtein(o, t) / t.length : o.length ? 1 : 0,
    wer: tw.length ? levenshtein(ow, tw) / tw.length : ow.length ? 1 : 0,
  };
}

// ─── Running ────────────────────────────────────────────────────────────────

interface Row {
  model: string;
  category: string;
  page: string;
  ok: boolean;
  error?: string;
  attempts: number;
  result?: OcrResult;
  /** What the call would cost at list price (comparable across free and paid) */
  listCostUsd?: number | null;
  cer?: number;
  wer?: number;
}

async function pool<T>(items: T[], size: number, fn: (item: T) => Promise<void>) {
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(size, items.length) }, async () => {
      while (next < items.length) await fn(items[next++]);
    })
  );
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Free tiers rate-limit: wait and retry those, so a model isn't scored on its quota */
async function ocrWithRetry(model: string, image: { base64: string; mimeType: string }, handwritten: boolean) {
  for (let attempt = 1; ; attempt++) {
    try {
      return { result: await ocrWithModel(model, image, { handwritten }), attempts: attempt };
    } catch (err: any) {
      const message = String(err?.message ?? err);
      const transient = /429|rate.?limit|quota|resource.?exhausted|503|overloaded|unavailable|timed? ?out|ECONNRESET|fetch failed/i.test(message);
      if (!transient || attempt >= 4) throw Object.assign(new Error(message), { attempts: attempt });
      const wait = 15_000 * attempt;
      console.log(`   ${model}: ${message.slice(0, 60)}. Retrying in ${wait / 1000} s`);
      await sleep(wait);
    }
  }
}

await refreshPrices().catch(() => console.log("Could not load OpenRouter prices; list costs will be missing"));
const samples = await loadSamples();
if (!samples.length) throw new Error(`No pages found under ${samplesDir}/<category>/`);

// ─── Draft transcriptions ───────────────────────────────────────────────────

if (draftModel) {
  const todo = samples.filter((s) => s.truth === undefined);
  console.log(`Drafting ${todo.length} transcription(s) with ${draftModel}…`);
  await pool(todo, concurrency, async (s) => {
    try {
      const { result } = await ocrWithRetry(draftModel, { base64: s.jpeg.toString("base64"), mimeType: "image/jpeg" }, s.category.startsWith("handwritten"));
      const draftPath = s.truthPath.replace(/\.txt$/, ".draft.txt");
      writeFileSync(draftPath, result.text);
      console.log(`   wrote ${draftPath}`);
    } catch (err: any) {
      console.log(`   ${s.category}/${s.name}: failed (${err.message.slice(0, 80)})`);
    }
  });
  console.log(
    "\nNext: open each page next to its .draft.txt, fix every mistake (and remove [?…] / [illegible] markers once you've read the word yourself), then rename it to .txt."
  );
  process.exit(0);
}

// ─── Benchmark ──────────────────────────────────────────────────────────────

const runId = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
const outDir = join(outRoot, runId);
mkdirSync(outDir, { recursive: true });

// Keep the prepared pages, to compare outputs against exactly what the models saw
for (const s of samples) {
  const dir = join(outDir, "pages", s.category);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${s.name}.jpg`), s.jpeg);
}

const withTruth = samples.filter((s) => s.truth !== undefined).length;
console.log(`${samples.length} page(s), ${withTruth} with a correct transcription. Models: ${models.length}`);

// Spread each provider's calls out: interleave models instead of running one model's pages back to back
const jobs = samples.flatMap((sample) => models.map((model) => ({ model, sample })));
const rows: Row[] = [];
let done = 0;
console.log(`${jobs.length} requests → ${outDir}`);

await pool(jobs, concurrency, async ({ model, sample }) => {
  const row: Row = { model, category: sample.category, page: sample.name, ok: false, attempts: 0 };
  try {
    const { result, attempts } = await ocrWithRetry(
      model,
      { base64: sample.jpeg.toString("base64"), mimeType: "image/jpeg" },
      sample.category.startsWith("handwritten")
    );
    const [provider, ...rest] = model.split(":");
    Object.assign(row, {
      ok: true,
      attempts,
      result,
      listCostUsd: listCost(provider, rest.join(":"), result.inputTokens ?? 0, result.outputTokens ?? 0),
    });
    if (sample.truth !== undefined) Object.assign(row, errorRates(result.text, sample.truth));
    const dir = join(outDir, "outputs", model.replace(/[:/]/g, "_"), sample.category);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `${sample.name}.txt`), result.text);
  } catch (err: any) {
    row.error = err?.message || String(err);
    row.attempts = err?.attempts ?? 1;
  }
  rows.push(row);
  done++;
  const tag = row.ok ? (row.cer !== undefined ? `CER ${(row.cer * 100).toFixed(1)}%` : "ok") : `FAILED ${row.error?.slice(0, 80)}`;
  console.log(`[${done}/${jobs.length}] ${model} · ${sample.category}/${sample.name} · ${tag}`);
});

// ─── Report ─────────────────────────────────────────────────────────────────

const pct = (n?: number) => (n === undefined || Number.isNaN(n) ? "—" : `${(n * 100).toFixed(1)}%`);
const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN);
const money = (n: number) => (Number.isNaN(n) ? "—" : `$${n.toFixed(2)}`);

function summarise(subset: Row[]) {
  const ok = subset.filter((r) => r.ok);
  const scored = ok.filter((r) => r.cer !== undefined);
  const reported = ok.map((r) => r.result!.costUsd).filter((c): c is number => typeof c === "number");
  const list = ok.map((r) => r.listCostUsd).filter((c): c is number => typeof c === "number");
  return {
    pages: subset.length,
    failed: subset.length - ok.length,
    scored: scored.length,
    cer: avg(scored.map((r) => r.cer!)),
    wer: avg(scored.map((r) => r.wer!)),
    worstCer: scored.length ? Math.max(...scored.map((r) => r.cer!)) : NaN,
    unsure: avg(ok.map((r) => r.result!.uncertainCount)),
    illegible: avg(ok.map((r) => r.result!.illegibleCount)),
    latency: avg(ok.map((r) => r.result!.latencyMs)) / 1000,
    tokensIn: avg(ok.map((r) => r.result!.inputTokens ?? NaN).filter((n) => !Number.isNaN(n))),
    tokensOut: avg(ok.map((r) => r.result!.outputTokens ?? NaN).filter((n) => !Number.isNaN(n))),
    /** Charged, per 1,000 pages (free tier = 0) */
    paidPer1k: reported.length ? avg(reported) * 1000 : model0(subset) ? 0 : NaN,
    /** At list price, per 1,000 pages */
    listPer1k: list.length ? avg(list) * 1000 : NaN,
  };
}

/** Google direct calls report no cost: free tier */
function model0(subset: Row[]) {
  return subset.length > 0 && subset[0].model.startsWith("gemini:");
}

const categories = [...new Set(samples.map((s) => s.category))];
const lines: string[] = [
  `# OCR benchmark: ${runId}`,
  "",
  `${samples.length} page(s) in ${categories.length} categor${categories.length === 1 ? "y" : "ies"}, ${withTruth} with a correct transcription, × ${models.length} model(s).`,
  "",
  "- **CER / WER**: character / word error rate against the correct transcription (lower is better). < 2 % CER is excellent for print, < 8 % good for handwriting.",
  "- **Worst page**: the highest CER on a single page; one unusable page matters more than the average suggests.",
  "- **[?] / [illegible]**: how often the model flagged uncertainty instead of guessing.",
  "- **$ / 1,000 pages**: charged = what was billed (Google's free tier is $0); list = at OpenRouter's list price, comparable across models.",
  "",
];

const header = "| Model | Pages | Failed | CER | WER | Worst page | [?] / page | [illegible] / page | Latency | Tokens in / out | $ / 1k charged | $ / 1k list |";
const sep = "|---|---|---|---|---|---|---|---|---|---|---|---|";
const num1 = (n: number) => (Number.isNaN(n) ? "—" : n.toFixed(1));
const fmtRow = (model: string, s: ReturnType<typeof summarise>) =>
  `| ${model} | ${s.pages} | ${s.failed} | ${pct(s.cer)} | ${pct(s.wer)} | ${pct(s.worstCer)} | ${num1(s.unsure)} | ${num1(s.illegible)} | ` +
  `${Number.isNaN(s.latency) ? "—" : `${s.latency.toFixed(1)} s`} | ` +
  `${Number.isNaN(s.tokensIn) ? "—" : `${Math.round(s.tokensIn)} / ${Math.round(s.tokensOut)}`} | ${money(s.paidPer1k)} | ${money(s.listPer1k)} |`;

// Decision rule (docs/ocr-plan.md): the cheapest model whose CER is within 1 point
// of the best, among models that read every page. Picked twice: overall (the
// free tier wins ties) and among paid models, for the fallback the app keeps
// for when the free tier is used up.
function recommend(category: string) {
  const stats = models
    .map((model) => ({ model, s: summarise(rows.filter((r) => r.model === model && (category === "(all)" || r.category === category))) }))
    .filter(({ s }) => s.pages > 0 && s.failed === 0 && s.scored > 0 && !Number.isNaN(s.cer));
  if (!stats.length) return null;
  // What a page actually costs: billed amount where known (OpenRouter may route to
  // a pricier host than the list price), else list price; Google's free tier is 0
  const cost = ({ model, s }: (typeof stats)[number]) =>
    model.startsWith("gemini:") ? 0 : !Number.isNaN(s.paidPer1k) ? s.paidPer1k : Number.isNaN(s.listPer1k) ? Infinity : s.listPer1k;
  const pickFrom = (pool: typeof stats) => {
    if (!pool.length) return null;
    const best = Math.min(...pool.map(({ s }) => s.cer));
    const close = pool.filter(({ s }) => s.cer <= best + 0.01).sort((a, b) => cost(a) - cost(b) || a.s.cer - b.s.cer);
    return { pick: close[0], best, close: close.length, cost: cost(close[0]) };
  };
  return { overall: pickFrom(stats), paid: pickFrom(stats.filter(({ model }) => !model.startsWith("gemini:"))) };
}

for (const category of ["(all)", ...categories]) {
  lines.push(`## ${category}`, "", header, sep);
  for (const model of models) {
    const subset = rows.filter((r) => r.model === model && (category === "(all)" || r.category === category));
    if (subset.length) lines.push(fmtRow(model, summarise(subset)));
  }
  const rec = recommend(category);
  if (rec?.overall) {
    const line = (label: string, r: NonNullable<typeof rec.overall>) =>
      `**${label}:** \`${r.pick.model}\` (CER ${pct(r.pick.s.cer)}; best ${pct(r.best)}; cheapest of ${r.close} within 1 point; ` +
      `${r.cost === 0 ? "free tier" : `${money(r.cost)} / 1,000 pages`})`;
    lines.push("", line("Pick", rec.overall));
    if (rec.paid && rec.paid.pick.model !== rec.overall.pick.model) lines.push("", line("Paid fallback", rec.paid));
  } else if (withTruth === 0) {
    lines.push("", "_No correct transcriptions yet: compare the outputs by eye, or run with `--draft-truth` and correct the drafts._");
  }
  lines.push("");
}

const failures = rows.filter((r) => !r.ok);
if (failures.length) {
  lines.push("## Failures", "");
  for (const f of failures) lines.push(`- ${f.model} · ${f.category}/${f.page} (after ${f.attempts} attempt(s)): ${f.error?.slice(0, 200)}`);
  lines.push("");
}

writeFileSync(join(outDir, "report.md"), lines.join("\n"));
writeFileSync(join(outDir, "results.json"), JSON.stringify(rows, null, 2));
console.log(`\nReport: ${join(outDir, "report.md")}`);
process.exit(0);
