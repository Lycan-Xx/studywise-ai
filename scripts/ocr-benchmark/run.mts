/**
 * OCR benchmark: run sample pages through candidate models and compare accuracy,
 * honesty (uncertainty markers), speed and cost.
 *
 *   npx tsx scripts/ocr-benchmark/run.mts [--samples benchmark/samples]
 *        [--models gemini:gemini-2.5-flash,openrouter:google/gemini-2.5-flash-lite]
 *        [--concurrency 2] [--out benchmark/results]
 *
 * Samples: benchmark/samples/<category>/<page>.(jpg|jpeg|png|webp), optionally
 * with <page>.txt holding the correct transcription. See docs/ocr-plan.md.
 */
import "dotenv/config";
import { readdirSync, readFileSync, mkdirSync, writeFileSync, existsSync, statSync } from "node:fs";
import { join, extname, basename, resolve } from "node:path";
import { ocrWithModel, type OcrResult } from "../../server/services/ocr/OcrService.ts";

// ─── Options ────────────────────────────────────────────────────────────────

const DEFAULT_MODELS = [
  "gemini:gemini-2.5-flash-lite",
  "gemini:gemini-2.5-flash",
  "openrouter:google/gemini-2.5-flash-lite",
  "openrouter:deepseek/deepseek-v4.1-flash",
  "openrouter:qwen/qwen2.5-vl-72b-instruct",
  "mistral:mistral-ocr-latest",
];

function arg(name: string, fallback: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

const samplesDir = resolve(arg("samples", "benchmark/samples"));
const outRoot = resolve(arg("out", "benchmark/results"));
const concurrency = Math.max(1, Number(arg("concurrency", "2")));
let models = arg("models", DEFAULT_MODELS.join(",")).split(",").map((s) => s.trim()).filter(Boolean);

// Skip providers whose key is missing instead of failing every page
const keyFor: Record<string, string> = { gemini: "GEMINI_API_KEY", openrouter: "OPENROUTER_API_KEY", mistral: "MISTRAL_API_KEY" };
const skipped = models.filter((m) => !process.env[keyFor[m.split(":")[0]]]);
models = models.filter((m) => !skipped.includes(m));
if (skipped.length) console.log(`Skipping (no API key): ${skipped.join(", ")}`);
if (!models.length) throw new Error("No models to run: set GEMINI_API_KEY / OPENROUTER_API_KEY / MISTRAL_API_KEY");

// ─── Samples ────────────────────────────────────────────────────────────────

interface Sample { category: string; name: string; path: string; mimeType: string; truth?: string }

const MIME: Record<string, string> = { ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".webp": "image/webp" };

function imageSize(buf: Buffer): { w: number; h: number } | null {
  if (buf.readUInt32BE(0) === 0x89504e47) return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) }; // PNG
  if (buf[0] === 0xff && buf[1] === 0xd8) { // JPEG: walk segments to SOFn
    let i = 2;
    while (i < buf.length - 9) {
      if (buf[i] !== 0xff) { i++; continue; }
      const marker = buf[i + 1];
      const len = buf.readUInt16BE(i + 2);
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
        return { h: buf.readUInt16BE(i + 5), w: buf.readUInt16BE(i + 7) };
      }
      i += 2 + len;
    }
  }
  return null;
}

function loadSamples(): Sample[] {
  if (!existsSync(samplesDir)) throw new Error(`No samples folder at ${samplesDir} — see docs/ocr-plan.md`);
  const samples: Sample[] = [];
  for (const category of readdirSync(samplesDir).sort()) {
    const dir = join(samplesDir, category);
    if (!statSync(dir).isDirectory()) continue;
    for (const file of readdirSync(dir).sort()) {
      const ext = extname(file).toLowerCase();
      if (!MIME[ext]) continue;
      const name = basename(file, extname(file));
      const truthPath = join(dir, `${name}.txt`);
      samples.push({
        category,
        name,
        path: join(dir, file),
        mimeType: MIME[ext],
        truth: existsSync(truthPath) ? readFileSync(truthPath, "utf8") : undefined,
      });
    }
  }
  return samples;
}

// ─── Scoring ────────────────────────────────────────────────────────────────

/** Compare content, not formatting: drop Markdown syntax and resolve markers. */
export function normalise(text: string): string {
  return text
    .replace(/\[\?([^\]\n]+)\]/g, "$1") // best guess counts as the guess
    .replace(/\[illegible\]/gi, " ")
    .replace(/\[diagram:[^\]]*\]/gi, " ")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/^\s*(?:[-*+]|\d+[.)])\s+/gm, "")
    .replace(/[|*_`>$\\]/g, " ")
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/[–—]/g, "-")
    .replace(/\s+/g, " ")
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

// ─── Run ────────────────────────────────────────────────────────────────────

interface Row {
  model: string; category: string; page: string;
  ok: boolean; error?: string;
  result?: OcrResult; cer?: number; wer?: number;
}

async function pool<T>(items: T[], limit: number, fn: (item: T) => Promise<void>) {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) await fn(items[next++]);
  }));
}

const samples = loadSamples();
if (!samples.length) throw new Error(`No images found under ${samplesDir}/<category>/`);

for (const s of samples) {
  const buf = readFileSync(s.path);
  const size = imageSize(buf);
  if (buf.length > 4 * 1024 * 1024 || (size && Math.max(size.w, size.h) > 2400)) {
    console.warn(`⚠️ ${s.category}/${s.name}: ${size ? `${size.w}×${size.h}` : ""} ${(buf.length / 1e6).toFixed(1)} MB — ` +
      `the app sends pages at ≤1600px, so resize for a realistic comparison`);
  }
}

const runId = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
const outDir = join(outRoot, runId);
mkdirSync(outDir, { recursive: true });

const jobs = models.flatMap((model) => samples.map((sample) => ({ model, sample })));
const rows: Row[] = [];
let done = 0;
console.log(`Running ${samples.length} page(s) × ${models.length} model(s) = ${jobs.length} requests → ${outDir}`);

await pool(jobs, concurrency, async ({ model, sample }) => {
  const image = { base64: readFileSync(sample.path).toString("base64"), mimeType: sample.mimeType };
  const row: Row = { model, category: sample.category, page: sample.name, ok: false };
  try {
    const result = await ocrWithModel(model, image, { handwritten: sample.category.startsWith("handwritten") });
    row.ok = true;
    row.result = result;
    if (sample.truth !== undefined) Object.assign(row, errorRates(result.text, sample.truth));
    const dir = join(outDir, "outputs", model.replace(/[:/]/g, "_"), sample.category);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `${sample.name}.txt`), result.text);
  } catch (err: any) {
    row.error = err?.message || String(err);
  }
  rows.push(row);
  done++;
  const tag = row.ok ? (row.cer !== undefined ? `CER ${(row.cer * 100).toFixed(1)}%` : "ok") : `FAILED ${row.error?.slice(0, 80)}`;
  console.log(`[${done}/${jobs.length}] ${model} · ${sample.category}/${sample.name} · ${tag}`);
});

// ─── Report ─────────────────────────────────────────────────────────────────

const pct = (n?: number) => (n === undefined || Number.isNaN(n) ? "—" : `${(n * 100).toFixed(1)}%`);
const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN);

function summarise(subset: Row[]) {
  const ok = subset.filter((r) => r.ok);
  const scored = ok.filter((r) => r.cer !== undefined);
  const costs = ok.map((r) => r.result!.costUsd).filter((c): c is number => typeof c === "number");
  return {
    pages: subset.length,
    failed: subset.length - ok.length,
    cer: avg(scored.map((r) => r.cer!)),
    wer: avg(scored.map((r) => r.wer!)),
    unsure: avg(ok.map((r) => r.result!.uncertainCount)),
    illegible: avg(ok.map((r) => r.result!.illegibleCount)),
    latency: avg(ok.map((r) => r.result!.latencyMs)) / 1000,
    tokensIn: avg(ok.map((r) => r.result!.inputTokens ?? NaN).filter((n) => !Number.isNaN(n))),
    tokensOut: avg(ok.map((r) => r.result!.outputTokens ?? NaN).filter((n) => !Number.isNaN(n))),
    costPerPage: costs.length ? avg(costs) : NaN,
  };
}

const categories = [...new Set(samples.map((s) => s.category))];
const lines: string[] = [
  `# OCR benchmark — ${runId}`,
  "",
  `${samples.length} page(s) in ${categories.length} categories × ${models.length} model(s).`,
  "CER/WER only for pages with a ground-truth .txt; lower is better.",
  "Cost: reported by OpenRouter, estimated for Mistral; Gemini direct shows tokens (free tier = $0).",
  "",
];

const header = "| Model | Pages | Failed | CER | WER | [?] / page | [illegible] / page | Latency | Tokens in/out | $ / page | $ / 1,000 pages |";
const sep = "|---|---|---|---|---|---|---|---|---|---|---|";
const fmtRow = (model: string, s: ReturnType<typeof summarise>) =>
  `| ${model} | ${s.pages} | ${s.failed} | ${pct(s.cer)} | ${pct(s.wer)} | ${Number.isNaN(s.unsure) ? "—" : s.unsure.toFixed(1)} | ` +
  `${Number.isNaN(s.illegible) ? "—" : s.illegible.toFixed(1)} | ${Number.isNaN(s.latency) ? "—" : `${s.latency.toFixed(1)} s`} | ` +
  `${Number.isNaN(s.tokensIn) ? "—" : `${Math.round(s.tokensIn)}/${Math.round(s.tokensOut)}`} | ` +
  `${Number.isNaN(s.costPerPage) ? "—" : `$${s.costPerPage.toFixed(5)}`} | ${Number.isNaN(s.costPerPage) ? "—" : `$${(s.costPerPage * 1000).toFixed(2)}`} |`;

for (const category of ["(all)", ...categories]) {
  lines.push(`## ${category}`, "", header, sep);
  for (const model of models) {
    const subset = rows.filter((r) => r.model === model && (category === "(all)" || r.category === category));
    if (subset.length) lines.push(fmtRow(model, summarise(subset)));
  }
  lines.push("");
}

const failures = rows.filter((r) => !r.ok);
if (failures.length) {
  lines.push("## Failures", "");
  for (const f of failures) lines.push(`- ${f.model} · ${f.category}/${f.page}: ${f.error?.slice(0, 200)}`);
  lines.push("");
}

writeFileSync(join(outDir, "report.md"), lines.join("\n"));
writeFileSync(join(outDir, "results.json"), JSON.stringify(rows, null, 2));
console.log(`\nReport: ${join(outDir, "report.md")}`);
