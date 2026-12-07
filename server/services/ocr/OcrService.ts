/**
 * Page OCR with a configurable chain of vision models.
 *
 * Shared by the live ingest pipeline and scripts/ocr-benchmark, so the
 * benchmark measures exactly the prompt and request settings used in production.
 *
 * Model specs are "<provider>:<model>", e.g.
 *   gemini:gemini-2.5-flash                 Google AI Studio (GEMINI_API_KEY)
 *   openrouter:google/gemini-2.5-flash-lite OpenRouter (OPENROUTER_API_KEY)
 *   mistral:mistral-ocr-latest              Mistral OCR API (MISTRAL_API_KEY)
 *
 * The chain comes from OCR_MODELS (comma-separated, tried in order); pages the
 * student marks as handwritten use OCR_MODELS_HANDWRITTEN when it is set.
 */

import { recordAiCall } from '../../lib/usage.js';

export type OcrProvider = "gemini" | "openrouter" | "mistral";

export interface OcrImage {
  /** Base64 without the data: prefix */
  base64: string;
  mimeType: string; // image/jpeg | image/png | image/webp
}

export interface OcrOptions {
  /** Course or subject name, helps with technical vocabulary */
  hint?: string;
  handwritten?: boolean;
  timeoutMs?: number;
}

export interface OcrResult {
  text: string;
  model: string; // the spec that produced it
  latencyMs: number;
  inputTokens?: number;
  outputTokens?: number;
  /** USD when the API reports it (OpenRouter) or it can be derived (Mistral) */
  costUsd?: number;
  /** [?word] best guesses */
  uncertainCount: number;
  /** [illegible] spans */
  illegibleCount: number;
}

export class OcrError extends Error {
  constructor(
    message: string,
    /** Worth trying again / trying the next model (rate limit, timeout, 5xx) */
    public readonly retryable: boolean,
    public readonly status?: number
  ) {
    super(message);
    this.name = "OcrError";
  }
}

// google/gemini-2.5-flash was withdrawn from OpenRouter (Dec 2026); Flash-Lite is
// the paid fallback for when Google's free tier is rate-limited.
export const DEFAULT_OCR_MODELS = "gemini:gemini-2.5-flash,openrouter:google/gemini-2.5-flash-lite";

/** Mistral OCR has no token usage; price per page in USD (check mistral.ai/pricing). */
const MISTRAL_PRICE_PER_PAGE = Number(process.env.MISTRAL_OCR_PRICE_PER_PAGE ?? 0.004);

export function buildOcrPrompt(opts: OcrOptions = {}): string {
  const subject = opts.hint?.trim()
    ? `The page comes from study material for "${opts.hint.trim().slice(0, 120)}"; expect its technical vocabulary.`
    : "The page comes from a university student's study material.";
  const kind = opts.handwritten
    ? "The page is handwritten lecture notes. Read every word carefully, including margin notes and arrows that add content."
    : "The page may be a scan or a phone photo of a typed handout, or handwritten notes.";

  return [
    "Transcribe the text on this page exactly as written.",
    subject,
    kind,
    "",
    "Rules:",
    "- Verbatim: do not summarise, explain, translate, reorder or correct the content. Keep the author's wording, spelling of names, numbers and units.",
    "- Output Markdown: '#'/'##' for headings and titles, '-' or '1.' for lists, Markdown tables for tables. Plain paragraphs otherwise.",
    "- If you can read a word but are not sure, write your best guess as [?word].",
    "- If a word or passage cannot be read at all, write [illegible]. Never invent text to fill a gap.",
    "- Skip page furniture: running headers/footers, page numbers, watermarks, stamps, punch holes.",
    "- Diagrams: write [diagram: short description] and transcribe any labels in it.",
    "- Chemical formulae and simple equations: plain text as written, e.g. H2SO4, CO2, pH = -log[H+], x^2 + 3x = 0. The text is shown as plain Markdown, so do not wrap these in $ signs or LaTeX.",
    "- Only maths that cannot be written in plain text (fractions, integrals, matrices): LaTeX between $ signs.",
    "- Crossed-out text: leave it out.",
    "- If the page has no text, output exactly: [blank page]",
    "",
    "Output only the transcription, with no preamble and no code fences.",
  ].join("\n");
}

export function parseModelSpec(spec: string): { provider: OcrProvider; model: string } {
  const i = spec.indexOf(":");
  const provider = spec.slice(0, i).trim() as OcrProvider;
  const model = spec.slice(i + 1).trim();
  if (i < 0 || !model || !["gemini", "openrouter", "mistral"].includes(provider)) {
    throw new Error(`Invalid OCR model spec "${spec}" (expected gemini:…, openrouter:… or mistral:…)`);
  }
  return { provider, model };
}

export function ocrModelChain(handwritten = false): string[] {
  const raw =
    (handwritten && process.env.OCR_MODELS_HANDWRITTEN) || process.env.OCR_MODELS || DEFAULT_OCR_MODELS;
  return raw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

/** Tidy the model output and count uncertainty markers. */
export function cleanOcrText(raw: string): { text: string; uncertainCount: number; illegibleCount: number } {
  let text = raw.trim();
  // Unwrap a ```markdown … ``` fence if the model added one anyway
  const fence = text.match(/^```[a-zA-Z]*\s*\n([\s\S]*?)\n```$/);
  if (fence) text = fence[1].trim();
  if (/^\[blank page\]$/i.test(text)) text = "";
  return {
    text,
    uncertainCount: (text.match(/\[\?[^\]\n]+\]/g) || []).length,
    illegibleCount: (text.match(/\[illegible\]/gi) || []).length,
  };
}

interface RawOcr {
  text: string;
  inputTokens?: number;
  outputTokens?: number;
  costUsd?: number;
}

async function fetchJson(url: string, init: RequestInit, timeoutMs: number): Promise<any> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...init, signal: controller.signal });
    const body = await res.text();
    if (!res.ok) {
      const retryable = res.status === 429 || res.status === 408 || res.status >= 500;
      throw new OcrError(`HTTP ${res.status}: ${body.slice(0, 300)}`, retryable, res.status);
    }
    try {
      return JSON.parse(body);
    } catch {
      throw new OcrError(`Invalid JSON from ${new URL(url).host}`, true);
    }
  } catch (err: any) {
    if (err instanceof OcrError) throw err;
    if (err?.name === "AbortError") throw new OcrError(`Timed out after ${timeoutMs} ms`, true);
    throw new OcrError(err?.message || String(err), true);
  } finally {
    clearTimeout(timer);
  }
}

function requireKey(name: string): string {
  const key = process.env[name];
  if (!key || key.startsWith("your_")) throw new OcrError(`${name} is not set`, false);
  return key;
}

/**
 * OCR needs no reasoning; thinking only adds latency and (billed) tokens.
 * Gemini 2.x switches it off with a zero budget; Gemini 3+ rejects that and
 * takes a level instead, the lowest of which differs per model.
 * (Flash-Lite 2.x thinks only when asked; Pro cannot switch it off.)
 */
function geminiThinking(model: string, level: "minimal" | "low"): Record<string, unknown> | undefined {
  if (/^gemini-([3-9]|\d{2})/.test(model)) return { thinkingLevel: level };
  if (/flash/.test(model)) return { thinkingBudget: 0 };
  return undefined;
}

async function ocrGemini(model: string, image: OcrImage, prompt: string, timeoutMs: number): Promise<RawOcr> {
  const key = requireKey("GEMINI_API_KEY");
  const request = (level: "minimal" | "low") => {
    const thinkingConfig = geminiThinking(model, level);
    return fetchJson(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": key },
        body: JSON.stringify({
          contents: [{ parts: [{ inline_data: { mime_type: image.mimeType, data: image.base64 } }, { text: prompt }] }],
          generationConfig: { temperature: 0, maxOutputTokens: 8192, ...(thinkingConfig ? { thinkingConfig } : {}) },
        }),
      },
      timeoutMs
    );
  };
  let data: any;
  try {
    data = await request("minimal");
  } catch (err: any) {
    // Some Gemini 3 models don't offer the "minimal" level
    if (!/thinking level/i.test(String(err?.message))) throw err;
    data = await request("low");
  }

  const candidate = data?.candidates?.[0];
  const text = (candidate?.content?.parts || []).map((p: any) => p?.text || "").join("");
  if (!text && candidate?.finishReason && candidate.finishReason !== "STOP") {
    // RECITATION / SAFETY: another model may succeed
    throw new OcrError(`Gemini stopped: ${candidate.finishReason}`, true);
  }
  const usage = data?.usageMetadata;
  return {
    text,
    inputTokens: usage?.promptTokenCount,
    // Thinking tokens are billed as output
    outputTokens: usage ? (usage.candidatesTokenCount ?? 0) + (usage.thoughtsTokenCount ?? 0) : undefined,
  };
}

async function ocrOpenRouter(model: string, image: OcrImage, prompt: string, timeoutMs: number): Promise<RawOcr> {
  try {
    return await openRouterRequest(model, image, prompt, timeoutMs, { enabled: false });
  } catch (err: any) {
    // Some models (e.g. OpenAI's GPT-5 family) can't switch reasoning off: use the least
    if (!/reasoning is mandatory|cannot be disabled/i.test(String(err?.message))) throw err;
    return openRouterRequest(model, image, prompt, timeoutMs, { effort: "minimal" });
  }
}

async function openRouterRequest(
  model: string,
  image: OcrImage,
  prompt: string,
  timeoutMs: number,
  reasoning: Record<string, unknown>
): Promise<RawOcr> {
  const key = requireKey("OPENROUTER_API_KEY");
  const data = await fetchJson(
    "https://openrouter.ai/api/v1/chat/completions",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${key}`,
        "HTTP-Referer": process.env.SITE_URL || "http://localhost",
        "X-Title": process.env.APP_NAME || "StudyWise",
      },
      body: JSON.stringify({
        model,
        temperature: 0,
        max_tokens: 8192,
        reasoning,
        usage: { include: true },
        messages: [
          {
            role: "user",
            content: [
              { type: "text", text: prompt },
              { type: "image_url", image_url: { url: `data:${image.mimeType};base64,${image.base64}` } },
            ],
          },
        ],
      }),
    },
    timeoutMs
  );
  if (data?.error) throw new OcrError(`OpenRouter: ${JSON.stringify(data.error).slice(0, 300)}`, true);
  const content = data?.choices?.[0]?.message?.content;
  const text = Array.isArray(content) ? content.map((c: any) => c?.text || "").join("") : content || "";
  return {
    text,
    inputTokens: data?.usage?.prompt_tokens,
    outputTokens: data?.usage?.completion_tokens,
    costUsd: typeof data?.usage?.cost === "number" ? data.usage.cost : undefined,
  };
}

async function ocrMistral(model: string, image: OcrImage, _prompt: string, timeoutMs: number): Promise<RawOcr> {
  // Dedicated OCR endpoint: no prompt, returns Markdown per page. It has no
  // [?word]/[illegible] convention, so its uncertainty counts are always 0.
  const key = requireKey("MISTRAL_API_KEY");
  const data = await fetchJson(
    "https://api.mistral.ai/v1/ocr",
    {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
      body: JSON.stringify({
        model,
        document: { type: "image_url", image_url: `data:${image.mimeType};base64,${image.base64}` },
      }),
    },
    timeoutMs
  );
  const pages: any[] = data?.pages || [];
  const text = pages.map((p) => p?.markdown || "").join("\n\n");
  const processed = data?.usage_info?.pages_processed ?? pages.length;
  return { text, costUsd: processed * MISTRAL_PRICE_PER_PAGE };
}

/** OCR one page with one specific model. */
export async function ocrWithModel(spec: string, image: OcrImage, opts: OcrOptions = {}): Promise<OcrResult> {
  const { provider, model } = parseModelSpec(spec);
  const prompt = buildOcrPrompt(opts);
  const timeoutMs = opts.timeoutMs ?? 90_000;
  const started = Date.now();

  let raw: RawOcr;
  try {
    raw =
      provider === "gemini"
        ? await ocrGemini(model, image, prompt, timeoutMs)
        : provider === "openrouter"
          ? await ocrOpenRouter(model, image, prompt, timeoutMs)
          : await ocrMistral(model, image, prompt, timeoutMs);
  } catch (err) {
    recordAiCall({ provider, model, latencyMs: Date.now() - started, ok: false, error: err instanceof Error ? err.message : String(err) });
    throw err;
  }
  recordAiCall({
    provider,
    model,
    inputTokens: raw.inputTokens,
    outputTokens: raw.outputTokens,
    reportedCostUsd: raw.costUsd,
    latencyMs: Date.now() - started,
    ok: true,
  });

  const cleaned = cleanOcrText(raw.text);
  return {
    ...cleaned,
    model: spec,
    latencyMs: Date.now() - started,
    inputTokens: raw.inputTokens,
    outputTokens: raw.outputTokens,
    costUsd: raw.costUsd,
  };
}

/** How long a model is skipped after a rate limit / outage (shared across requests). */
const cooldownUntil = new Map<string, number>();
const COOLDOWN_MS = 60_000;

/**
 * OCR one page, trying each model of the chain in order. A rate-limited or
 * failing model is skipped for a minute so concurrent pages don't all wait on it.
 */
export async function ocrPage(image: OcrImage, opts: OcrOptions = {}): Promise<OcrResult> {
  const chain = ocrModelChain(opts.handwritten);
  const errors: string[] = [];
  const now = Date.now();
  // Cooling-down models go last rather than being dropped: better slow than failed
  const ordered = [
    ...chain.filter((m) => (cooldownUntil.get(m) ?? 0) <= now),
    ...chain.filter((m) => (cooldownUntil.get(m) ?? 0) > now),
  ];

  for (const spec of ordered) {
    try {
      return await ocrWithModel(spec, image, opts);
    } catch (err) {
      const e = err instanceof OcrError ? err : new OcrError(String(err), true);
      errors.push(`${spec}: ${e.message}`);
      if (e.retryable) cooldownUntil.set(spec, Date.now() + COOLDOWN_MS);
      console.warn(`⚠️ OCR via ${spec} failed: ${e.message}`);
    }
  }
  throw new OcrError(`All OCR models failed — ${errors.join(" | ")}`, true);
}
