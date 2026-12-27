// Ensure environment variables are loaded first
import { escapeLatexInJson } from '../lib/latexJson.js';
import "../config.js";
import { recordAiCall } from '../lib/usage.js';

import { GoogleGenerativeAI } from "@google/generative-ai";
import { createHash } from "crypto";
import { nanoid } from "nanoid";
import { createLogger } from "../lib/logger.js";

const log = createLogger("ai");
import {
  splitIntoSections,
  adaptiveLimits,
  MODULE_LENGTHS,
  type HeadingHint,
  type HeadingDetectionMethod,
  type ModuleLength,
} from "./moduleSplitter.js";
import type { CourseProgress } from "./CourseProgress.js";
import { normaliseTopicWeights } from "./examWeights.js";
import { difficultyGuidance, type QuestionDifficulty } from "../../shared/difficulty.js";
import { examPatternBrief, patternTemplateBlock } from "./examPatternPrompt.js";

export type PatternQuestionType = "multiple-choice" | "true-false";

export interface ExamPatternSection {
  name: string;
  /** Only the two question types the app can grade */
  questionType: PatternQuestionType;
  count: number;
  marksEach?: number;
  instruction?: string;
  styleExample?: string;
}

/** One past question kept as a template for close variants */
export interface ExamQuestionTemplate {
  question: string;
  section?: string;
  topic?: string;
  questionType?: PatternQuestionType;
  marks?: number;
  /** The values/details a teacher usually changes between variants */
  vary?: string;
}

export interface ExamPatternTopic {
  name: string;
  weight?: number;
}

/** The structure of a past exam paper, used to shape new tests. */
export interface ExamPattern {
  totalQuestions: number;
  totalMarks?: number;
  durationMinutes?: number;
  sections: ExamPatternSection[];
  difficultyMix?: { easy?: number; medium?: number; hard?: number };
  topics: ExamPatternTopic[];
  /** Past questions kept as templates: new tests imitate their pattern closely */
  questionTemplates?: ExamQuestionTemplate[];
  /** Verbatim stems (older saved patterns only; kept in sync from questionTemplates) */
  originalQuestions: string[];
  styleNotes?: string;
  /** The course modules were written by the AI from the paper's topics */
  generatedNotes?: boolean;
  /** How many past papers these topics were merged from (weight averaging) */
  topicSources?: number;
  /** Which module covers which paper topic (see topicWeights.ts) */
  mapping?: { signature: string; byModule: Record<string, number>; uncovered: string[] };
}

interface GenerateQuestionsOptions {
  content: string;
  difficulty: QuestionDifficulty;
  questionCount: number;
  questionTypes: string[];
  subject?: string;
  focus?: string;
  /** The student's notes about the course (exam format, what the lecturer stresses) */
  instructions?: string | null;
  /** A past paper's structure to imitate (fresh questions, never copies) */
  pattern?: ExamPattern | null;
  /** 'structure' (default) follows the paper's exact sections (exams); 'style' only its phrasing/types (module quizzes) */
  patternMode?: "structure" | "style";
  /** Original question texts the generated questions must not repeat */
  avoidQuestions?: string[];
}

interface GeneratedQuestion {
  id: string;
  type: "multiple-choice" | "true-false" | "short-answer" | "essay";
  question: string;
  options?: string[];
  correctAnswer: string | string[];
  explanation: string;
  difficulty: QuestionDifficulty;
  points: number;
  sourceText: string;
  sourceOffset?: number;
  sourceLength?: number;
  confidence?: number;
}

interface AIResponse {
  questions: GeneratedQuestion[];
  metadata: {
    totalQuestions: number;
    estimatedTime: number;
    difficulty: string;
    subject?: string;
    contentHash: string;
  };
}

interface AIProvider {
  name: string;
  available: boolean;
  requestCount: number;
  lastReset: number;
  maxRequests: number;
  resetInterval: number;
  priority: number;
  costPerToken?: number;
  maxTokens?: number;
  cooldownUntil?: number;
}

// ─── Provider directory (June 2026) ────────────────────────────────────────
//
// FREE TIER PROVIDERS — zero-cost, permanent:
//
//  Google AI Studio (api.google.dev / aistudio)
//    gemini-2.5-flash        1 M context  1,500 RPD  10 RPM  FREE ✅
//    gemini-2.5-flash-lite   1 M context  1,500 RPD  15 RPM  FREE ✅
//    NOTE: gemini-2.0-flash was retired June 1 2026 — do not use.
//          Pro models are now paid-only as of April 2026.
//
//  Groq (api.groq.com — OpenAI-compatible)
//    llama-3.1-8b-instant    128 K context  14,400 RPD  30 RPM  FREE ✅  fastest/highest volume
//    llama-3.3-70b-versatile 128 K context   1,000 RPD  30 RPM  FREE ✅  best quality open model
//    llama-4-scout            10 M context   1,000 RPD  30 RPM  FREE ✅  massive context window
//    NOTE: rate limits are per-organisation, not per-key.
//
//  Cerebras (api.cerebras.ai — OpenAI-compatible, world's fastest inference)
//    llama-3.3-70b           128 K context  1 M tokens/day  30 RPM  FREE ✅
//    NOTE: free tier context window starts at 8 K; request expansion via dashboard.
//          1 M tokens/day is the daily budget (input+output combined).
//
//  OpenRouter free tier (:free suffix — 20 RPM, 200 RPD without credits)
//    meta-llama/llama-4-scout:free        10 M context  large-doc champion  FREE ✅
//    deepseek/deepseek-r1:free           128 K context  best free reasoning  FREE ✅
//    qwen/qwen3-235b-a22b:free           128 K context  best free coding     FREE ✅
//    openai/gpt-oss-120b:free            131 K context  strong general model FREE ✅
//    meta-llama/llama-3.3-70b:free       128 K context  reliable fallback    FREE ✅
//    NOTE: :free roster rotates — check openrouter.ai/models?order=top-weekly&supported_parameters=tools
//
// PAID (your account — lowest cost per token):
//  DeepSeek via OpenRouter (openrouter.ai — billed to your credits)
//    deepseek/deepseek-v4-flash  1M context  ~$0.05/M in  ~$0.09-0.14/M out  PRIORITY ✅
//    (prices vary by snapshot/provider — requests ask OpenRouter for the cheapest provider)
//    NOTE: no :free suffix on paid entries — :free forces the capped free tier.
//  DeepSeek direct (api.deepseek.com — OpenAI-compatible)
//    deepseek-v4-flash     1 M context  $0.14/M in  $0.28/M out  YOUR KEY ✅
//    NOTE: legacy aliases deepseek-chat / deepseek-reasoner deprecated 2026-07-24.
//           Update to deepseek-v4-flash before then.
// ──────────────────────────────────────────────────────────────────────────

/** Thrown when no provider could produce a usable response. Message is safe to show users. */
export class AIUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AIUnavailableError";
  }
}

/** A reply that parsed as JSON but is not a usable test (e.g. a missing answer key) */
class QuestionFormatError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "QuestionFormatError";
  }
}

// Upper bound on generated tokens per request. Must fit the largest valid
// response (e.g. 20 questions with explanations + source quotes).
const MAX_OUTPUT_TOKENS = 8192;

// Extra request fields for paid OpenRouter models. Every prompt in this service
// asks for a single JSON object, so JSON mode is safe to force on.
const PAID_OPENROUTER_OPTIONS = {
  response_format: { type: "json_object" },
  // Hidden reasoning tokens are billed as output and add nothing to this task.
  reasoning: { enabled: false },
  // The same model is listed by many providers at very different prices.
  provider: { sort: "price" },
};

class MultiProviderAIService {
  private providers: Map<string, AIProvider> = new Map();
  private geminiAI: GoogleGenerativeAI | null = null;
  private cache = new Map<string, { data: AIResponse; timestamp: number; expiresAt: number }>();

  constructor() {
    this.initializeProviders();
    setInterval(() => this.cleanupCache(), 60 * 60 * 1000);
    setInterval(() => this.resetProviderLimits(), 60 * 1000);
  }

  private initializeProviders() {
    // ── 1. Google Gemini (AI Studio free tier) ──────────────────────────────
    // gemini-2.0-flash was shut down June 1 2026 — using 2.5 Flash now.
    // NOTE (security): server-side key only. Never read VITE_GEMINI_API_KEY here —
    // Vite inlines VITE_* vars into the client bundle, exposing the key publicly.
    const geminiKey = process.env.GEMINI_API_KEY;
    if (geminiKey) {
      this.geminiAI = new GoogleGenerativeAI(geminiKey);

      // Gemini 2.5 Flash — 1M context, 1,500 RPD free.
      // Role: dedicated IMAGE OCR provider (see extractTextFromImage) + text fallback.
      // Text priority is intentionally 2 — DeepSeek V4 Flash (OpenRouter paid) is priority 1.
      this.providers.set("gemini-2.5-flash", {
        name: "Gemini 2.5 Flash (Google AI Studio)",
        available: true,
        requestCount: 0,
        lastReset: Date.now(),
        maxRequests: 10,      // 10 RPM on free tier (conservative)
        resetInterval: 60 * 1000,
        priority: 2,
        costPerToken: 0,
        maxTokens: 1_000_000,
      });

      // Secondary: Gemini 2.5 Flash-Lite — cheaper/faster, same 1M context, 1,500 RPD free
      this.providers.set("gemini-2.5-flash-lite", {
        name: "Gemini 2.5 Flash-Lite (Google AI Studio)",
        available: true,
        requestCount: 0,
        lastReset: Date.now(),
        maxRequests: 15,      // 15 RPM on free tier
        resetInterval: 60 * 1000,
        priority: 2,
        costPerToken: 0,
        maxTokens: 1_000_000,
      });

      log.debug("✅ Gemini 2.5 Flash + Flash-Lite initialized (free tier, 1M context)");
    }

    // ── 2. Groq (LPU inference — ultra fast, fully OpenAI-compatible) ───────
    // Free tier: no credit card. Rate limits are per-organisation.
    // NOTE (security): server-side key only — VITE_* vars leak into the client bundle.
    const groqKey = process.env.GROQ_API_KEY;
    if (groqKey && groqKey !== "your_groq_api_key") {
      // Llama 3.1 8B — 14,400 RPD free; best for high-volume, fast tasks
      this.providers.set("groq-llama-3.1-8b", {
        name: "Llama 3.1 8B Instant (Groq Free)",
        available: true,
        requestCount: 0,
        lastReset: Date.now(),
        maxRequests: 30,      // 30 RPM
        resetInterval: 60 * 1000,
        priority: 3,
        costPerToken: 0,
        maxTokens: 128_000,
      });

      // Llama 3.3 70B — 1,000 RPD free; best quality open model on Groq
      this.providers.set("groq-llama-3.3-70b", {
        name: "Llama 3.3 70B Versatile (Groq Free)",
        available: true,
        requestCount: 0,
        lastReset: Date.now(),
        maxRequests: 30,      // 30 RPM
        resetInterval: 60 * 1000,
        priority: 2,
        costPerToken: 0,
        maxTokens: 128_000,
      });

      // Llama 4 Scout — 1,000 RPD free; 10M native context window (massive docs)
      this.providers.set("groq-llama-4-scout", {
        name: "Llama 4 Scout 17B (Groq Free, 10M ctx)",
        available: true,
        requestCount: 0,
        lastReset: Date.now(),
        maxRequests: 30,      // 30 RPM
        resetInterval: 60 * 1000,
        priority: 2,
        costPerToken: 0,
        maxTokens: 10_000_000, // 10M context window — perfect for 15-20 page docs
      });

      log.debug("✅ Groq initialized: Llama 3.1 8B (14.4K RPD) + Llama 3.3 70B + Llama 4 Scout (10M ctx)");
    } else {
      log.debug("ℹ️ GROQ_API_KEY not set — Groq providers disabled (free, worth enabling)");
    }

    // ── 3. Cerebras (wafer-scale WSE — fastest inference on the planet) ─────
    // Free tier: 1M tokens/day, 30 RPM, no credit card.
    // Sign up at cloud.cerebras.ai — takes < 5 min.
    // NOTE (security): server-side key only — VITE_* vars leak into the client bundle.
    const cerebrasKey = process.env.CEREBRAS_API_KEY;
    if (cerebrasKey && cerebrasKey !== "your_cerebras_api_key") {
      this.providers.set("cerebras-llama-3.3-70b", {
        name: "Llama 3.3 70B (Cerebras Free, 2300 tok/s)",
        available: true,
        requestCount: 0,
        lastReset: Date.now(),
        maxRequests: 30,      // 30 RPM free tier
        resetInterval: 60 * 1000,
        priority: 3,
        costPerToken: 0,
        maxTokens: 128_000,   // request 128K expansion in dashboard (default 8K)
      });

      log.debug("✅ Cerebras initialized: Llama 3.3 70B @ ~2,300 tok/s (1M tokens/day free)");
    } else {
      log.debug("ℹ️ CEREBRAS_API_KEY not set — Cerebras disabled (free, sign up at cloud.cerebras.ai)");
    }

    // ── 4. DeepSeek direct (your paid key — best value frontier model) ─────
    // deepseek-chat alias maps to deepseek-v4-flash until 2026-07-24, then deprecated.
    // Using explicit deepseek-v4-flash now to avoid breakage.
    // 1M context window, $0.14/M input tokens ($0.28/M output).
    // NOTE (security): server-side key only — VITE_* vars leak into the client bundle.
    const deepseekKey = process.env.DEEPSEEK_API_KEY;
    if (deepseekKey && deepseekKey !== "your_deepseek_api_key") {
      this.providers.set("deepseek-v4-flash", {
        name: "DeepSeek V4 Flash (1M ctx, your key)",
        available: true,
        requestCount: 0,
        lastReset: Date.now(),
        maxRequests: 60,
        resetInterval: 60 * 1000,
        priority: 2,                // text fallback behind OpenRouter DeepSeek V4 Flash (priority 1)
        costPerToken: 0.00014,   // ≈ $0.14/M input tokens (see directory note for full pricing)
        maxTokens: 1_000_000,
      });

      log.debug("✅ DeepSeek V4 Flash initialized (1M context, paid key)");
    }

    // ── 5. OpenRouter (paid priority provider + free-tier fallbacks) ────────
    // Paid entries bill your OpenRouter credits (no :free suffix, no 50 RPD cap).
    // :free entries stay zero-cost (20 RPM / 200 RPD without credits).
    // Free models include heavy hitters: Llama 4 Scout 10M ctx, DeepSeek R1, Qwen3 235B.
    // NOTE (security): server-side key only — VITE_* vars leak into the client bundle.
    const openrouterKey = process.env.OPENROUTER_API_KEY;
    if (openrouterKey && openrouterKey !== "your_openrouter_api_key") {
      // ── PRIORITY TEXT PROVIDER: DeepSeek V4 Flash (OpenRouter paid) ──
      // ~$0.05/M input, ~$0.09-0.14/M output, 1M context (checked Dec 2026).
      // Writing questions from supplied text doesn't need a frontier model; V4 Flash
      // holds strict JSON well and costs well under $0.001 per 10-question test.
      // V4.1 Flash was dropped: it targets coding/agent work and lists up to ~10x
      // the output price on some snapshots.
      this.providers.set("or-deepseek-v4-flash", {
        name: "DeepSeek V4 Flash (OpenRouter Paid)",
        available: true,
        requestCount: 0,
        lastReset: Date.now(),
        maxRequests: 60,        // paid tier is credit-limited, not RPD-capped
        resetInterval: 60 * 1000,
        priority: 1,            // first choice for all text generation
        costPerToken: 0.14 / 1_000_000, // $/token, output-weighted (generation is output-heavy)
        maxTokens: 1_000_000,   // 1M context — full docs in a single call
      });

      // The free OpenRouter models listed here before (Llama 4 Scout, DeepSeek R1,
      // Qwen3 235B, GPT-OSS 120B, Llama 3.3 70B — all ":free") were withdrawn by
      // Dec 2026; failing over to them only wasted retries. Free fallbacks now
      // come from Gemini, Cerebras and Groq directly.

      log.debug("✅ OpenRouter initialized: DeepSeek V4 Flash (paid, priority)");
    } else {
      log.debug("ℹ️ OPENROUTER_API_KEY not set — OpenRouter free models disabled");
    }

    const activeRealProviders = this.providers.size;
    log.debug(`🤖 Multi-provider AI service ready — ${activeRealProviders} provider(s)`);
    if (activeRealProviders === 0) {
      console.error("❌ No AI provider keys configured — question generation will fail. Set OPENROUTER_API_KEY.");
    }

    // Warn loudly at startup if critical keys are clearly wrong — saves a lot of debugging
    const orKey = process.env.OPENROUTER_API_KEY || "";
    if (orKey && orKey !== "your_openrouter_api_key" && !orKey.startsWith("sk-or-")) {
      console.warn("⚠️  OPENROUTER_API_KEY looks wrong — OpenRouter keys start with 'sk-or-'. All OpenRouter providers will 401.");
    }
    const dsKey = process.env.DEEPSEEK_API_KEY || "";
    if (dsKey && dsKey !== "your_deepseek_api_key" && !dsKey.startsWith("sk-")) {
      console.warn("⚠️  DEEPSEEK_API_KEY looks wrong — DeepSeek keys start with 'sk-'. Provider may fail.");
    }
    if (activeRealProviders <= 2) {
      console.warn(`⚠️  Only ${activeRealProviders} real provider(s) active — system is fragile. Add more API keys.`);
    }

    // Off by default: on Render's free tier the server cold-starts often, and
    // pinging every provider each time spends paid credits and free daily quota.
    // Any failure also put the provider on cooldown. Set AI_HEALTHCHECK_ON_START=true
    // to run it while debugging provider keys.
    if (process.env.AI_HEALTHCHECK_ON_START === "true") {
      setTimeout(() => this.healthCheck(), 1500);
    }
  }

  private resetProviderLimits() {
    const now = Date.now();
    for (const [, provider] of this.providers) {
      if (now - provider.lastReset >= provider.resetInterval) {
        provider.requestCount = 0;
        provider.lastReset = now;
      }
    }
  }

  // ── Request helpers ──────────────────────────────────────────────────────

  private async makeGeminiRequest(model: string, prompt: string): Promise<string> {
    // NOTE (security): server-side key only — VITE_* vars leak into the client bundle.
    const geminiKey = process.env.GEMINI_API_KEY;
    if (!geminiKey) throw new Error("Gemini API key not configured");

    // Map internal provider IDs to actual Gemini model names
    const modelMap: Record<string, string> = {
      "gemini-2.5-flash": "gemini-2.5-flash",
      "gemini-2.5-flash-lite": "gemini-2.5-flash-lite",
    };
    const modelName = modelMap[model] ?? "gemini-2.5-flash";

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 30_000);
    const started = Date.now();
    let recorded = false;
    const record = (call: { inputTokens?: number; outputTokens?: number; ok: boolean; error?: string }) => {
      recorded = true;
      recordAiCall({ provider: "gemini", model: modelName, latencyMs: Date.now() - started, ...call });
    };

    try {
      const response = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${modelName}:generateContent?key=${geminiKey}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            contents: [{ parts: [{ text: prompt }] }],
            generationConfig: {
              temperature: 0.3,
              maxOutputTokens: MAX_OUTPUT_TOKENS,
              // Thinking tokens count against maxOutputTokens and add latency;
              // extracting questions from given text doesn't need them.
              thinkingConfig: { thinkingBudget: 0 },
            },
          }),
          signal: controller.signal,
        }
      );

      if (!response.ok) {
        const err = await response.text().catch(() => response.statusText);
        record({ ok: false, error: `HTTP ${response.status}` });
        throw new Error(`Gemini API error ${response.status}: ${err}`);
      }

      const data = await response.json();
      const candidate = data?.candidates?.[0];
      const meta = data?.usageMetadata;
      record({
        inputTokens: meta?.promptTokenCount,
        // thinking tokens are billed as output
        outputTokens: (meta?.candidatesTokenCount ?? 0) + (meta?.thoughtsTokenCount ?? 0),
        ok: candidate?.finishReason !== "MAX_TOKENS" && !!candidate?.content?.parts?.[0]?.text,
        error: candidate?.finishReason === "MAX_TOKENS" ? "truncated" : undefined,
      });
      if (candidate?.finishReason === "MAX_TOKENS") {
        throw new Error(`Response truncated: Gemini output exceeded ${MAX_OUTPUT_TOKENS} tokens`);
      }
      const text = candidate?.content?.parts?.[0]?.text;
      if (!text) throw new Error("Invalid response format from Gemini API");

      clearTimeout(timeoutId);
      return text;
    } catch (error) {
      clearTimeout(timeoutId);
      if (!recorded) record({ ok: false, error: error instanceof Error ? error.message : String(error) });
      if (error instanceof Error && error.name === "AbortError") {
        throw new Error("Request timeout: Gemini API did not respond within 30 s");
      }
      throw error;
    }
  }

  /**
   * IMAGE OCR — dedicated path for scanned pages / photos of text.
   * Always uses Gemini 2.5 Flash (multimodal, free tier) regardless of which
   * provider is priority 1 for text. Text-only models (DeepSeek, Llama, …)
   * cannot accept image input, so OCR must never go through the failover chain.
   *
   * @param imageBase64 raw base64 image data (no data: prefix)
   * @param mimeType e.g. "image/png" | "image/jpeg" | "image/webp"
   * @returns extracted plain text, verbatim (no summarising)
   */
  async extractTextFromImage(imageBase64: string, mimeType: string): Promise<string> {
    const geminiKey = process.env.GEMINI_API_KEY;
    if (!geminiKey) throw new Error("Gemini API key not configured (required for image OCR)");

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 60_000);

    try {
      const response = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${geminiKey}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            contents: [
              {
                parts: [
                  {
                    text: "Transcribe all visible text in this image verbatim. Preserve line breaks and reading order. Output plain text only — no commentary, no markdown, no summaries.",
                  },
                  { inline_data: { mime_type: mimeType, data: imageBase64 } },
                ],
              },
            ],
            generationConfig: { temperature: 0 },
          }),
          signal: controller.signal,
        }
      );

      if (!response.ok) {
        const err = await response.text().catch(() => response.statusText);
        throw new Error(`Gemini OCR error ${response.status}: ${err}`);
      }

      const data = await response.json();
      const text = data?.candidates?.[0]?.content?.parts?.[0]?.text;
      if (!text) throw new Error("Invalid OCR response format from Gemini API");

      clearTimeout(timeoutId);
      return text;
    } catch (error) {
      clearTimeout(timeoutId);
      if (error instanceof Error && error.name === "AbortError") {
        throw new Error("Request timeout: Gemini OCR did not respond within 60 s");
      }
      throw error;
    }
  }

  /** Generic OpenAI-compatible request — used by Groq, Cerebras, DeepSeek, OpenRouter */
  private async makeOpenAICompatibleRequest(
    baseUrl: string,
    apiKey: string,
    model: string,
    prompt: string,
    extraHeaders: Record<string, string> = {},
    timeoutMs = 45_000,
    extraBody: Record<string, unknown> = {}
  ): Promise<string> {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
    const provider = /openrouter/.test(baseUrl) ? "openrouter" : /groq/.test(baseUrl) ? "groq"
      : /cerebras/.test(baseUrl) ? "cerebras" : /deepseek/.test(baseUrl) ? "deepseek" : new URL(baseUrl).hostname;
    const started = Date.now();
    let recorded = false;
    const record = (call: { inputTokens?: number; outputTokens?: number; reportedCostUsd?: number; ok: boolean; error?: string }) => {
      recorded = true;
      recordAiCall({ provider, model, latencyMs: Date.now() - started, ...call });
    };

    try {
      const response = await fetch(`${baseUrl}/chat/completions`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
          ...extraHeaders,
        },
        body: JSON.stringify({
          model,
          messages: [{ role: "user", content: prompt }],
          // 2,000 truncated 20-question tests and every module-split response.
          // Providers bill only the tokens actually generated, so a higher cap is free.
          max_tokens: MAX_OUTPUT_TOKENS,
          temperature: 0.3,
          ...extraBody,
        }),
        signal: controller.signal,
      });

      if (!response.ok) {
        const err = await response.text().catch(() => response.statusText);
        record({ ok: false, error: `HTTP ${response.status}` });
        throw new Error(`API error ${response.status}: ${err}`);
      }

      const data = await response.json();
      clearTimeout(timeoutId);

      const choice = data?.choices?.[0];
      const content = choice?.message?.content;
      const usage = data?.usage;
      const empty = typeof content !== "string" || content.length === 0;
      record({
        inputTokens: usage?.prompt_tokens,
        outputTokens: usage?.completion_tokens,
        reportedCostUsd: typeof usage?.cost === "number" ? usage.cost : undefined,
        ok: !empty && choice?.finish_reason !== "length",
        error: empty ? "empty completion" : choice?.finish_reason === "length" ? "truncated" : undefined,
      });
      if (typeof content !== "string" || content.length === 0) {
        throw new Error("Invalid response format: empty completion");
      }
      if (choice.finish_reason === "length") {
        throw new Error(`Response truncated: output exceeded ${MAX_OUTPUT_TOKENS} tokens`);
      }
      return content;
    } catch (error) {
      clearTimeout(timeoutId);
      if (!recorded) record({ ok: false, error: error instanceof Error ? error.message : String(error) });
      if (error instanceof Error && error.name === "AbortError") {
        throw new Error(`Request timeout after ${timeoutMs / 1000}s`);
      }
      throw error;
    }
  }

  private async makeGroqRequest(providerId: string, prompt: string): Promise<string> {
    const groqKey = process.env.GROQ_API_KEY;
    if (!groqKey) throw new Error("Groq API key not configured");

    const modelMap: Record<string, string> = {
      "groq-llama-3.1-8b": "llama-3.1-8b-instant",
      "groq-llama-3.3-70b": "llama-3.3-70b-versatile",
      "groq-llama-4-scout": "llama-4-scout-17b-16e-instruct",
    };
    const model = modelMap[providerId];
    if (!model) throw new Error(`Unknown Groq provider: ${providerId}`);

    return this.makeOpenAICompatibleRequest(
      "https://api.groq.com/openai/v1",
      groqKey,
      model,
      prompt
    );
  }

  private async makeCerebrasRequest(providerId: string, prompt: string): Promise<string> {
    const cerebrasKey = process.env.CEREBRAS_API_KEY;
    if (!cerebrasKey) throw new Error("Cerebras API key not configured");

    const modelMap: Record<string, string> = {
      "cerebras-llama-3.3-70b": "llama3.3-70b",
    };
    const model = modelMap[providerId];
    if (!model) throw new Error(`Unknown Cerebras provider: ${providerId}`);

    return this.makeOpenAICompatibleRequest(
      "https://api.cerebras.ai/v1",
      cerebrasKey,
      model,
      prompt
    );
  }

  private async makeDeepSeekRequest(providerId: string, prompt: string): Promise<string> {
    const deepseekKey = process.env.DEEPSEEK_API_KEY;
    if (!deepseekKey) throw new Error("DeepSeek API key not configured");

    const modelMap: Record<string, string> = {
      // Legacy alias deepseek-chat maps to deepseek-v4-flash until 2026-07-24;
      // using explicit name to avoid the deprecation cutover.
      "deepseek-v4-flash": "deepseek-v4-flash",
    };
    const model = modelMap[providerId] ?? "deepseek-v4-flash";

    return this.makeOpenAICompatibleRequest(
      "https://api.deepseek.com",
      deepseekKey,
      model,
      prompt
    );
  }

  private async makeOpenRouterRequest(providerId: string, prompt: string): Promise<string> {
    // NOTE (security): server-side key only — VITE_* vars leak into the client bundle.
    const openrouterKey = process.env.OPENROUTER_API_KEY;
    if (!openrouterKey || openrouterKey === "your_openrouter_api_key") {
      throw new Error("OpenRouter API key not configured");
    }

    // Paid models bill your OpenRouter credit (":free" models would not).
    const modelMap: Record<string, string> = {
      "or-deepseek-v4-flash": "deepseek/deepseek-v4-flash", // paid — priority text provider
    };
    const model = modelMap[providerId];
    if (!model) throw new Error(`Unknown OpenRouter provider: ${providerId}`);
    const isPaid = !model.endsWith(":free");

    const siteUrl = process.env.SITE_URL || process.env.VITE_SITE_URL || "http://localhost:3000";
    const appName = process.env.APP_NAME || process.env.VITE_APP_NAME || "StudyWise AI";

    return this.makeOpenAICompatibleRequest(
      "https://openrouter.ai/api/v1",
      openrouterKey,
      model,
      prompt,
      {
        "HTTP-Referer": siteUrl,
        "X-Title": appName,
      },
      60_000,  // OpenRouter free tier can be slower — 60 s timeout
      { ...(isPaid ? PAID_OPENROUTER_OPTIONS : {}), usage: { include: true } }
    );
  }

  // ── Provider dispatch ────────────────────────────────────────────────────

  private async makeProviderRequest(providerId: string, prompt: string): Promise<string> {
    const provider = this.providers.get(providerId);
    if (!provider) throw new Error(`Provider ${providerId} not found`);

    provider.requestCount++;

    try {
      let response: string;

      if (providerId.startsWith("gemini-")) {
        response = await this.makeGeminiRequest(providerId, prompt);
      } else if (providerId.startsWith("groq-")) {
        response = await this.makeGroqRequest(providerId, prompt);
      } else if (providerId.startsWith("cerebras-")) {
        response = await this.makeCerebrasRequest(providerId, prompt);
      } else if (providerId.startsWith("deepseek-")) {
        response = await this.makeDeepSeekRequest(providerId, prompt);
      } else if (providerId.startsWith("or-")) {
        response = await this.makeOpenRouterRequest(providerId, prompt);
      } else {
        throw new Error(`Unhandled provider type: ${providerId}`);
      }

      console.log(`✅ Request successful via ${provider.name}`);
      return response;
    } catch (error) {
      console.error(`❌ ${provider.name} failed: ${error instanceof Error ? error.message : error}`);

      if (error instanceof Error) {
        const msg = error.message;

        // 402 = billing/balance issue — NOT an auth failure; don't permanently disable,
        // use a long cooldown in case balance is topped up later in the session.
        if (msg.includes("402") || msg.toLowerCase().includes("insufficient balance")) {
          provider.available = false;
          provider.cooldownUntil = Date.now() + 3_600_000; // 1-hour cooldown, not permanent
          console.log(`💰 ${provider.name} insufficient balance — 1 h cooldown (top up your account)`);

        // 401 from OpenRouter means the key is wrong/missing — permanent for session
        // 401 from Gemini/Groq can be a transient token issue — add 5 min cooldown instead
        } else if (msg.includes("401") || msg.includes("Unauthorized") || msg.includes("User not found")) {
          if (msg.includes("User not found") || msg.includes("user not found")) {
            // OpenRouter-specific: "User not found" = bad key, disable for session
            provider.available = false;
            console.log(`🔐 ${provider.name} auth failed (bad key) — disabled for session`);
          } else {
            // Generic 401 — may be transient; try again in 5 min
            provider.available = false;
            provider.cooldownUntil = Date.now() + 5 * 60_000;
            console.log(`🔐 ${provider.name} auth issue — 5 min cooldown`);
          }
        } else if (msg.includes("model_not_found") || msg.includes("does not exist") || msg.includes("404")) {
          // Wrong model name — permanently disable so we don't keep retrying a dead model
          provider.available = false;
          console.log(`🚫 ${provider.name} model not found — disabled for session (check model ID)`);

        } else if (msg.includes("429") || msg.toLowerCase().includes("rate limit")) {
          provider.available = false;
          provider.cooldownUntil = Date.now() + 60_000;
          console.log(`⏳ ${provider.name} rate-limited — 60 s cooldown`);

        } else if (msg.includes("quota") || msg.includes("insufficient") || msg.includes("billing")) {
          provider.available = false;
          provider.cooldownUntil = Date.now() + 3_600_000;
          console.log(`💰 ${provider.name} quota/billing issue — 1 h cooldown`);

        } else if (msg.includes("503") || msg.includes("502") || msg.includes("unavailable") || msg.includes("timeout")) {
          provider.available = false;
          provider.cooldownUntil = Date.now() + 30_000;
          console.log(`🌐 ${provider.name} temporarily unavailable — 30 s cooldown`);
        }
      }

      throw error;
    }
  }

  // ── Failover orchestration ───────────────────────────────────────────────

  private async executeWithFailover(prompt: string, _options?: GenerateQuestionsOptions): Promise<string> {
    const attemptedProviders = new Set<string>();
    let lastError: Error | null = null;
    const maxAttempts = 6;

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const now = Date.now();

      const available = Array.from(this.providers.entries())
        .filter(([, p]) => {
          // Bring a provider back once its cooldown has expired. Providers disabled
          // without a cooldown (bad key, unknown model) stay off for the session.
          if (p.cooldownUntil && now >= p.cooldownUntil) {
            p.available = true;
            p.cooldownUntil = undefined;
            p.requestCount = 0;
            console.log(`✅ Provider ${p.name} cooldown expired — back online`);
          }
          if (!p.available || p.requestCount >= p.maxRequests) return false;
          // Skip providers whose context window is too small for this prompt
          // (≈4 chars per token, with a 50% safety buffer).
          if (p.maxTokens && prompt.length > p.maxTokens * 4 * 0.5) return false;
          return true;
        })
        .sort(([, a], [, b]) =>
          a.priority !== b.priority
            ? a.priority - b.priority
            : (a.costPerToken || 0) - (b.costPerToken || 0)
        );

      if (available.length === 0) {
        console.warn("⚠️ No providers available — waiting 2 s…");
        await this.sleep(2000);
        continue;
      }

      if (attempt === 0) {
        log.debug(`🔍 Available providers: ${available.map(([, p]) => p.name).join(", ")}`);
      }

      // Prefer untried providers; fall back to top available if all tried
      const providerId =
        available.find(([id]) => !attemptedProviders.has(id))?.[0] ?? available[0][0];

      attemptedProviders.add(providerId);
      const provider = this.providers.get(providerId)!;

      try {
        log.debug(`🔄 [Attempt ${attempt + 1}/${maxAttempts}] Trying ${provider.name}`);
        return await this.makeProviderRequest(providerId, prompt);
      } catch (error) {
        lastError = error as Error;
        console.warn(`❌ ${provider.name} failed: ${lastError.message}`);
        await this.sleep(1000);
      }
    }

    throw lastError ?? new Error("All AI providers exhausted after multiple attempts");
  }

  // ── Public API ───────────────────────────────────────────────────────────

  async generateQuestions(options: GenerateQuestionsOptions): Promise<AIResponse> {
    const contentHash = this.generateContentHash(options);
    const cached = this.getCachedQuestions(contentHash);
    if (cached) {
      log.debug("📋 Returning cached questions");
      return cached;
    }

    console.log(`🤖 Generating ${options.questionCount} questions — content length: ${options.content.length} chars`);
    const prompt = this.buildPrompt(options);

    try {
      let rejected: string | null = null;
      // A model can occasionally drop an answer key or explanation. Retry once
      // with the exact problem instead of saving a test with a guessed answer.
      for (let attempt = 0; attempt < 2; attempt++) {
        const ask =
          attempt === 0
            ? prompt
            : `${prompt}\n\nYour previous reply could not be used (${(rejected ?? "invalid questions").slice(0, 300)}). ` +
              'Return valid JSON only. Every question needs a non-empty "explanation", "options" with at least two choices, and "correctAnswer" copied exactly from one of those options.';
        const response = await this.executeWithFailover(ask, options);
        try {
          const parsed = this.parseAIResponse(response);
          this.validateQuestionsResponse(parsed);
          const result = this.processGeneratedQuestions(parsed, options);
          this.setCachedQuestions(contentHash, result);
          return result;
        } catch (error) {
          rejected = error instanceof Error ? error.message : String(error);
          console.warn(`⚠️  Question reply rejected (attempt ${attempt + 1}/2): ${rejected}`);
        }
      }
      throw new AIUnavailableError(
        "The AI returned questions without a complete answer key or explanation. Please try again."
      );
    } catch (error) {
      // Fail loudly. The old mock fallback saved placeholder "Option A" questions
      // as if they were a real test.
      console.error("❌ Question generation failed on all providers:", error);
      if (error instanceof AIUnavailableError) throw error;
      throw new AIUnavailableError(
        "The AI service is temporarily unavailable, so no questions were generated. Please try again in a minute."
      );
    }
  }

  private buildPrompt(options: GenerateQuestionsOptions): string {
    if (options.pattern) return this.buildPatternPrompt(options);
    const { content, difficulty, questionCount, questionTypes, focus } = options;
    const instructions = options.instructions?.trim().slice(0, 2000);

    // 15-20 pages ≈ 30K-50K chars; we pass full content and let the model handle it.
    // Cap at 80K chars (well within every provider's context window) to keep prompts sane.
    const MAX_CONTENT = 80_000;
    const optimizedContent =
      content.length > MAX_CONTENT
        ? content.substring(0, MAX_CONTENT) + "\n\n[Content truncated — focus on the above section]"
        : content;

    const isTrueFalseOnly =
      questionTypes.length === 1 && questionTypes[0] === "true-false";

    const exampleQuestion = isTrueFalseOnly
      ? {
          id: "q1",
          type: "true-false",
          question: "The Earth is flat.",
          options: ["True", "False"],
          correctAnswer: "False",
          explanation: "Scientific evidence confirms Earth is an oblate spheroid.",
          difficulty,
          points: difficulty === "easy" ? 1 : difficulty === "medium" ? 2 : 3,
          sourceText: "Evidence from satellite imagery confirms the Earth is round.",
        }
      : {
          id: "q1",
          type: "multiple-choice",
          question: "What is the capital of France?",
          options: ["London", "Berlin", "Paris", "Madrid"],
          correctAnswer: "Paris",
          explanation: "Paris is the capital and largest city of France.",
          difficulty,
          points: difficulty === "easy" ? 1 : difficulty === "medium" ? 2 : 3,
          sourceText: "The capital of France is Paris.",
        };

    const explanationRule = `- Every "explanation" must be a short, patient tutor explanation for a regular student (2-3 short sentences): say why the correct answer is right, and if a wrong option is tempting, say why it is wrong. Use plain everyday words and a tiny concrete example or analogy when it helps. Do not just repeat the question or say "as stated in the content".`;

    return `Generate exactly ${questionCount} test questions from this content:

CONTENT:
${optimizedContent}

REQUIREMENTS:
- Question Types: ${questionTypes.join(", ")}
- Question level: ${difficultyGuidance(difficulty)}
- Each question must be directly answerable from the provided content
- Include exact source text that supports each answer
- Do NOT hallucinate facts — only use information present in the content above
${explanationRule}
${focus ? `- Focus areas: ${focus}` : ""}
- Write chemical formulas and equations as LaTeX between $ signs.
${options.avoidQuestions?.length ? `- Do not repeat or reword these questions:\n${options.avoidQuestions.slice(-80).join("\n")}` : ""}
${instructions ? `- The student's notes about this course (follow them where the content allows, e.g. the exam's style or what the lecturer stresses; never ask about anything not in the content): ${instructions}` : ""}

RESPONSE FORMAT — Return valid JSON only (no markdown, no preamble):
{
  "questions": [
    ${JSON.stringify(exampleQuestion, null, 2)}
  ]
}

${
  isTrueFalseOnly
    ? 'IMPORTANT: ONLY provide true-false questions with ["True", "False"] as options.'
    : "IMPORTANT: If multiple question types were requested, provide a balanced mix."
}

Generate ${questionCount} questions now:`;
  }

  /**
   * Prompt for a test shaped by a past paper: the paper supplies structure,
   * types and phrasing style; the content supplies the facts. Original paper
   * questions are listed so the model changes them instead of repeating them.
   */
  private buildPatternPrompt(options: GenerateQuestionsOptions): string {
    const { content, difficulty, questionCount, questionTypes, focus, pattern } = options;
    const instructions = options.instructions?.trim().slice(0, 2000);
    const MAX_CONTENT = 80_000;
    const optimizedContent = content.length > MAX_CONTENT
      ? content.substring(0, MAX_CONTENT) + "\n\n[Content truncated — focus on the above section]"
      : content;

    const mode = options.patternMode ?? "structure";
    const sections = pattern?.sections ?? [];
    const structureTotal = sections.reduce((n, s) => n + (s.count || 0), 0);
    const targetCount =
      mode === "structure" && structureTotal > 0 ? structureTotal : questionCount;

    const sectionLines = sections
      .map((s, i) => {
        const marks = s.marksEach != null ? ` (${s.marksEach} mark${s.marksEach === 1 ? "" : "s"} each)` : "";
        const rule = s.instruction ? ` — ${s.instruction}` : "";
        const example = s.styleExample ? ` Example style: ${s.styleExample}` : "";
        return `${i + 1}. "${s.name}": ${s.count} × ${s.questionType}${marks}${rule}${example}`;
      })
      .join("\n");

    const mix = pattern?.difficultyMix;
    const mixLine = mix
      ? `- Original paper's difficulty mix (context only — the student's chosen level below always wins): easy ${Math.round((mix.easy ?? 0) * 100)}%, medium ${Math.round((mix.medium ?? 0) * 100)}%, hard ${Math.round((mix.hard ?? 0) * 100)}%`
      : "";
    const explanationRule = `- Every "explanation" must be a short, patient tutor explanation for a regular student (2-3 short sentences): say why the correct answer is right, and if a wrong option is tempting, say why it is wrong. Use plain everyday words and a tiny concrete example or analogy when it helps. Do not just repeat the question or say "as stated in the content".`;

    const templateBlock = pattern ? patternTemplateBlock(pattern, 60) : "";
    // Only questions already written for this same exam — never the past paper
    // templates, which are meant to be imitated closely.
    const alreadyWritten = (options.avoidQuestions ?? [])
      .map((q) => (typeof q === "string" ? q.replace(/\s+/g, " ").trim() : ""))
      .filter(Boolean)
      .slice(-40);

    const exampleQuestion = {
      id: "q1",
      type: "multiple-choice",
      question: "Which statement best describes ...?",
      options: ["...", "...", "...", "..."],
      correctAnswer: "...",
      explanation: "...",
      difficulty,
      points: difficulty === "easy" ? 1 : difficulty === "medium" ? 2 : 3,
      sourceText: "Exact sentence from the source content supporting the answer.",
    };

    return `You are a teacher writing a NEW test that closely imitates a past exam paper's question patterns — like a teacher who repeats the same kinds of questions but changes the numbers or small details.

SOURCE CONTENT — the new questions must test only this material:
${optimizedContent}

PAST PAPER PATTERN — imitate this structure, phrasing and question patterns closely:
- Style notes: ${pattern?.styleNotes || "none"}
${mixLine}
- Sections:
${sectionLines || "(no sections extracted)"}

${templateBlock ? `PAST QUESTION TEMPLATES — imitate these closely with fresh values/details; do NOT invent a different style:
${templateBlock}

` : ""}REQUIREMENTS:
- Write exactly ${targetCount} NEW questions of these types only: ${questionTypes.join(", ")}.
- Question level: ${difficultyGuidance(difficulty)} This chosen level OVERRIDES the original paper's difficulty mix; use the paper for structure, types and phrasing.
- ${
      mode === "structure"
        ? "Follow the paper's section structure, per-section counts and order as closely as possible."
        : "Follow the paper's question types, phrasing style and templates as closely as possible (do not copy the paper's difficulty feel)."
    }
- IMITATE THE PAST QUESTION TEMPLATES CLOSELY. For each new question, choose the template that fits the section and this material. Keep the same sentence structure, command words, wording pattern, number of steps, option layout and difficulty. Write a fresh parallel version by changing the numbers, names, units, places or small details, and make sure the answer matches those changes. For definition or conceptual templates with nothing to change, close or identical wording is fine. Never drift into a totally different question style.
- Every question must be directly answerable from the SOURCE CONTENT above. If a template tests a fact or uses data not in this source, keep its wording pattern and skill but use the matching fact from this source instead. Never use facts from the past paper that are not in the source.
- Include exact source text that supports each answer.
- Do NOT hallucinate facts — only use information present in the content above.
${explanationRule}
${focus ? `- Focus areas: ${focus}` : ""}
${instructions ? `- The student's notes about this course: ${instructions}` : ""}

${alreadyWritten.length ? `QUESTIONS ALREADY WRITTEN FOR THIS SAME EXAM — do NOT repeat or duplicate them:\n${alreadyWritten.map((q, i) => `${i + 1}. ${q}`).join("\n")}` : ""}

RESPONSE FORMAT — Return valid JSON only (no markdown, no preamble):
{
  "questions": [
    ${JSON.stringify(exampleQuestion, null, 2)}
  ]
}

IMPORTANT: Every question's "type" must be "multiple-choice" or "true-false" only.
Generate exactly ${targetCount} questions now:`;
  }

  private parseAIResponse(text: string): any {
    if (!text || text.trim().length < 10) throw new Error("Response too short or empty");

    let jsonText = text.trim()
      .replace(/^```json\s*/i, "")
      .replace(/\s*```$/,      "")
      .replace(/^```\s*/,      "")
      .replace(/\s*```$/,      "");

    // Find the outermost JSON object or array
    const objStart  = jsonText.indexOf("{");
    const arrStart  = jsonText.indexOf("[");
    let startIdx = -1, endIdx = -1;

    if (objStart !== -1 && (arrStart === -1 || objStart < arrStart)) {
      startIdx = objStart;
      endIdx   = jsonText.lastIndexOf("}") + 1;
    } else if (arrStart !== -1) {
      startIdx = arrStart;
      endIdx   = jsonText.lastIndexOf("]") + 1;
    }

    if (startIdx === -1) throw new Error("No JSON found in AI response");

    try {
      return JSON.parse(escapeLatexInJson(jsonText.substring(startIdx, endIdx)));
    } catch (e) {
      console.error("JSON parse failed. Preview:", jsonText.substring(startIdx, startIdx + 300));
      throw new Error(`Invalid JSON from AI: ${e instanceof Error ? e.message : e}`);
    }
  }

  private validateQuestionsResponse(parsed: any): void {
    if (!parsed.questions || !Array.isArray(parsed.questions) || parsed.questions.length === 0) {
      throw new QuestionFormatError("Response missing questions array or empty");
    }

    parsed.questions.forEach((q: any, index: number) => {
      const where = `Question ${index + 1}`;
      if (!q || typeof q !== "object") throw new QuestionFormatError(`${where} is not an object`);
      if (!q.question || typeof q.question !== "string" || !q.question.trim()) {
        throw new QuestionFormatError(`${where} is missing its question text`);
      }

      // Key normalisation — different models use different conventions:
      //   Gemini Flash / Flash-Lite: sometimes returns correct_answer (snake_case)
      //   Other models:              correctAnswer (camelCase) as instructed in the prompt
      if (!q.correctAnswer) {
        if (q.correct_answer) q.correctAnswer = q.correct_answer;
        else if (q.answer) q.correctAnswer = q.answer;
        else if (q.correct) q.correctAnswer = q.correct;
        else if (q.correct_option) q.correctAnswer = q.correct_option;
      }
      if (!q.sourceText && q.source_text) q.sourceText = q.source_text;

      const rawType = String(q.type ?? "multiple-choice").trim().toLowerCase();
      const isTrueFalse = ["true-false", "true_false", "tf", "boolean"].includes(rawType);
      const isMultipleChoice = !q.type || ["multiple-choice", "multiple_choice", "multiple choice", "mcq"].includes(rawType);
      if (!isTrueFalse && !isMultipleChoice) {
        throw new QuestionFormatError(`${where} has an unsupported type: ${q.type}`);
      }

      if (isTrueFalse) {
        const value = String(q.correctAnswer ?? "").trim().toLowerCase();
        if (["true", "t", "yes", "a"].includes(value)) q.correctAnswer = "True";
        else if (["false", "f", "no", "b"].includes(value)) q.correctAnswer = "False";
        else throw new QuestionFormatError(`${where} is true/false but its correctAnswer is not True or False`);
        q.type = "true-false";
        q.options = ["True", "False"];
      } else {
        if (!Array.isArray(q.options)) {
          throw new QuestionFormatError(`${where} is missing its options`);
        }
        const options = q.options
          .map((o: unknown) => (typeof o === "string" ? o.trim() : ""))
          .filter(Boolean);
        if (options.length < 2) throw new QuestionFormatError(`${where} needs at least two options`);
        if (new Set(options.map((o: string) => o.toLowerCase())).size < 2) {
          throw new QuestionFormatError(`${where} has duplicate options`);
        }
        const answer = q.correctAnswer;
        if (typeof answer !== "string" || !answer.trim()) {
          throw new QuestionFormatError(`${where} has no correctAnswer`);
        }
        const trimmed = answer.trim();
        let matched = options.find((o: string) => o === trimmed) ??
          options.find((o: string) => o.toLowerCase() === trimmed.toLowerCase());
        // Some models answer with the option letter instead of its text
        if (!matched && /^[A-Za-z]$/.test(trimmed)) {
          const at = trimmed.toUpperCase().charCodeAt(0) - 65;
          if (at >= 0 && at < options.length) matched = options[at];
        }
        if (!matched) {
          throw new QuestionFormatError(`${where}'s correctAnswer "${trimmed.slice(0, 60)}" is not one of its options`);
        }
        q.type = "multiple-choice";
        q.options = options;
        q.correctAnswer = matched;
      }

      if (typeof q.explanation !== "string" || q.explanation.trim().length < 10) {
        throw new QuestionFormatError(`${where} is missing a real explanation`);
      }
      q.explanation = q.explanation.trim();
    });
  }

  private processGeneratedQuestions(parsedResponse: any, options: GenerateQuestionsOptions): AIResponse {
    const questions = parsedResponse.questions || [];

    const processed: GeneratedQuestion[] = questions.map((q: any, index: number) => {
      let sourceText = q.sourceText || "Generated from your content";
      let sourceOffset = 0;
      let sourceLength = 0;

      if (q.sourceText && options.content && q.sourceText !== "Generated from your content") {
        const match = this.findBestSourceMatch(q.sourceText, options.content);
        sourceText   = match.text;
        sourceOffset = match.offset;
        sourceLength = match.length;
      }

      return {
        id: q.id || `q${index + 1}`,
        type: q.type,
        question: q.question.trim(),
        options: q.options,
        correctAnswer: q.correctAnswer,
        explanation: q.explanation,
        // The student's chosen level always wins over per-question labels.
        difficulty: options.difficulty,
        points: q.points || (options.difficulty === "easy" ? 1 : options.difficulty === "medium" ? 2 : 3),
        sourceText,
        sourceOffset,
        sourceLength,
        confidence: 0.85,
      };
    });

    return {
      questions: processed,
      metadata: {
        totalQuestions: processed.length,
        estimatedTime: processed.length * (options.difficulty === "easy" ? 1 : options.difficulty === "medium" ? 2 : 3),
        difficulty: options.difficulty,
        subject: options.subject,
        contentHash: this.generateContentHash(options),
      },
    };
  }

  private findBestSourceMatch(
    sourceText: string,
    content: string
  ): { text: string; offset: number; length: number } {
    const contentLower = content.toLowerCase();
    const sourceLower  = sourceText.toLowerCase();

    const exactIdx = contentLower.indexOf(sourceLower);
    if (exactIdx !== -1) {
      return { text: content.substring(exactIdx, exactIdx + sourceText.length), offset: exactIdx, length: sourceText.length };
    }

    for (const phrase of sourceText.split(/[.!?;,]/).filter(p => p.trim().length > 10)) {
      const phraseIdx = contentLower.indexOf(phrase.toLowerCase().trim());
      if (phraseIdx !== -1) {
        let start = phraseIdx;
        let end   = phraseIdx + phrase.length;
        while (start > 0 && !/[.!?\n]/.test(content[start - 1])) start--;
        while (end < content.length && !/[.!?\n]/.test(content[end])) end++;
        if (end < content.length && /[.!?]/.test(content[end])) end++;
        return { text: content.substring(start, end).trim(), offset: start, length: end - start };
      }
    }

    return { text: sourceText, offset: 0, length: 0 };
  }

  /**
   * Run a prompt that asks for a JSON object through the provider chain and
   * return the parsed object. Used by features with their own prompts (test
   * analysis, module formatting). Throws if no provider returns valid JSON.
   */
  async completeJson<T = any>(prompt: string, attempts = 2): Promise<T> {
    let lastError: unknown;
    for (let i = 0; i < attempts; i++) {
      try {
        const parsed = this.parseAIResponse(await this.executeWithFailover(prompt));
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed as T;
        lastError = new Error("AI reply was not a JSON object");
      } catch (err) {
        lastError = err;
      }
    }
    throw lastError instanceof Error ? lastError : new Error(String(lastError));
  }

  /**
   * Read the structure and question patterns of a past exam paper: sections,
   * types, counts, topics, and each question as a reusable template. Throws if
   * no provider returns usable JSON.
   */
  async extractExamPattern(content: string, subjectHint?: string): Promise<ExamPattern> {
    const MAX_INPUT = 80_000;
    const paper = content.length > MAX_INPUT ? content.slice(0, MAX_INPUT) : content;

    const prompt = `Analyse this past exam paper and describe its structure and question patterns so a NEW test can imitate how the teacher asks questions — closely repeating their wording style, steps and traps with fresh numbers/details.

${subjectHint ? `File/subject: ${subjectHint}\n` : ""}PAST PAPER:
${paper}

Return valid JSON only (no markdown, no preamble) with exactly this shape:
{
  "totalQuestions": 0,
  "totalMarks": 0,
  "durationMinutes": 0,
  "sections": [
    {
      "name": "Section A",
      "questionType": "multiple-choice",
      "count": 0,
      "marksEach": 1,
      "instruction": "the section's rubric/instruction",
      "styleExample": "one short example of how its questions are phrased"
    }
  ],
  "difficultyMix": { "easy": 0.4, "medium": 0.4, "hard": 0.2 },
  "topics": [ { "name": "topic name", "weight": 1 } ],
  "questionTemplates": [
    {
      "question": "the full question stem, verbatim",
      "section": "Section A",
      "topic": "which topic above it tests",
      "questionType": "multiple-choice",
      "marks": 1,
      "vary": "what a teacher changes in a variant: numbers, names, units, places, etc."
    }
  ],
  "styleNotes": "phrasing style, notable constraints, formatting"
}

Rules:
- Infer sections from the paper's own headings and instructions.
- "questionType" must be "multiple-choice" or "true-false" (the app grades only these); treat short-answer or essay sections as "multiple-choice" and note it in styleNotes.
- "topics": the subject topics the questions test, most important first.
- "weight": how much of the paper each topic represents, from 0 to 1 (the weights should add up to about 1).
- "questionTemplates": one entry per top-level question, up to 200, transcribing the question stem exactly. Copy the full stem including given values so the template can be closely imitated. For "vary", say what usually changes between versions of this question (e.g. "change the mass and volume, keep the formula"), or "nothing — definition question" for pure recall.
- "difficultyMix": fractions that sum to 1.
- "totalQuestions": the total number of top-level questions in the paper.
- "totalMarks": the sum of marks for all questions in the paper, even when the paper says to answer only some of them.
- "marksEach": marks for one question in that section; if questions have uneven marks, give the average and mention the range in styleNotes.
- "count": number of top-level numbered questions in the section. Sub-parts ((a), (b), (i), (ii)) belong to their question and are not counted separately.`;

    const raw = await this.completeJson<any>(prompt, 2);
    return this.normaliseExamPattern(raw, subjectHint);
  }

  /** Coerce whatever the model returned into a safe, predictable pattern. */
  private normaliseExamPattern(raw: any, _subjectHint?: string): ExamPattern {
    const rawSections = Array.isArray(raw?.sections) ? raw.sections : [];
    const sections: ExamPatternSection[] = [];
    for (const s of rawSections) {
      if (!s || typeof s !== "object") continue;
      const name =
        typeof s.name === "string" && s.name.trim() ? s.name.trim().slice(0, 80) : `Section ${sections.length + 1}`;
      const count = Math.max(1, Math.min(200, Math.round(Number(s.count ?? s.questions ?? 1)) || 1));
      const marksValue = s.marksEach ?? s.marks_each ?? s.marks;
      const marksEach = Number.isFinite(Number(marksValue)) ? Math.max(0, Number(marksValue)) : undefined;
      const instruction =
        typeof s.instruction === "string" ? s.instruction.trim().slice(0, 300) : undefined;
      const styleExample =
        typeof s.styleExample === "string"
          ? s.styleExample.trim().slice(0, 400)
          : typeof s.style_example === "string"
          ? s.style_example.trim().slice(0, 400)
          : undefined;
      sections.push({
        name,
        questionType: this.patternQuestionType(s.questionType ?? s.type ?? s.question_type),
        count,
        marksEach,
        instruction,
        styleExample,
      });
    }
    if (sections.length === 0) {
      sections.push({ name: "Questions", questionType: "multiple-choice", count: 10 });
    }
    const totalQuestions = sections.reduce((n, s) => n + s.count, 0);

    const topics: ExamPatternTopic[] = [];
    const seen = new Set<string>();
    const rawTopics = Array.isArray(raw?.topics) ? raw.topics : [];
    for (const t of rawTopics) {
      const name = typeof t === "string" ? t : typeof t?.name === "string" ? t.name : "";
      const clean = name.replace(/\s+/g, " ").trim().slice(0, 120);
      if (!clean || seen.has(clean.toLowerCase())) continue;
      seen.add(clean.toLowerCase());
      const weightValue = (t as any)?.weight;
      const weight = Number.isFinite(Number(weightValue)) ? Math.max(0, Number(weightValue)) : undefined;
      topics.push({ name: clean, weight });
    }
    if (topics.length === 0) {
      for (const s of sections) {
        if (!seen.has(s.name.toLowerCase())) {
          seen.add(s.name.toLowerCase());
          topics.push({ name: s.name });
        }
      }
    }
    // One paper's weights are a share of that paper: make them sum to 1 so
    // papers merged later contribute equally
    const normalisedTopics = normaliseTopicWeights(topics);

    const rawTemplates = Array.isArray(raw?.questionTemplates)
      ? raw.questionTemplates
      : Array.isArray(raw?.question_templates)
      ? raw.question_templates
      : [];
    const rawOriginals = Array.isArray(raw?.originalQuestions)
      ? raw.originalQuestions
      : Array.isArray(raw?.original_questions)
      ? raw.original_questions
      : [];
    const questionTemplates: ExamQuestionTemplate[] = [];
    const seenQuestions = new Set<string>();
    const addTemplate = (value: unknown) => {
      const obj: Record<string, any> | null =
        typeof value === "string"
          ? { question: value }
          : value && typeof value === "object"
          ? (value as Record<string, any>)
          : null;
      if (!obj) return;
      const clean = String(obj.question ?? obj.stem ?? obj.text ?? "").replace(/\s+/g, " ").trim().slice(0, 600);
      if (clean.length < 8) return;
      const key = clean.toLowerCase();
      if (seenQuestions.has(key)) return;
      seenQuestions.add(key);
      const rawType = String(obj.questionType ?? obj.question_type ?? obj.type ?? "").toLowerCase();
      const questionType: PatternQuestionType | undefined =
        rawType.includes("true") || rawType === "tf" || rawType.includes("boolean")
          ? "true-false"
          : rawType.includes("multiple") || rawType === "mcq"
          ? "multiple-choice"
          : undefined;
      const marksValue = obj.marks ?? obj.marksEach ?? obj.marks_each;
      const marks = Number.isFinite(Number(marksValue)) ? Math.max(0, Number(marksValue)) : undefined;
      const cleanField = (v: unknown, max: number) =>
        typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) || undefined : undefined;
      questionTemplates.push({
        question: clean,
        section: cleanField(obj.section ?? obj.sectionName ?? obj.section_name, 80),
        topic: cleanField(obj.topic, 120),
        questionType,
        marks,
        vary: cleanField(obj.vary ?? obj.changeHint ?? obj.change_hint ?? obj.change, 220),
      });
    };
    for (const t of rawTemplates) {
      addTemplate(t);
      if (questionTemplates.length >= 200) break;
    }
    if (questionTemplates.length === 0) {
      for (const q of rawOriginals) {
        addTemplate(q);
        if (questionTemplates.length >= 200) break;
      }
    }
    const originalQuestions = questionTemplates.map((t) => t.question);

    const dm = raw?.difficultyMix ?? raw?.difficulty_mix;
    const fraction = (v: any) =>
      Number.isFinite(Number(v)) ? Math.max(0, Math.min(1, Number(v))) : undefined;
    const difficultyMix =
      dm && typeof dm === "object"
        ? { easy: fraction(dm.easy), medium: fraction(dm.medium), hard: fraction(dm.hard) }
        : undefined;

    const totalMarksValue = raw?.totalMarks ?? raw?.total_marks;
    const totalMarks = Number.isFinite(Number(totalMarksValue)) ? Math.max(0, Number(totalMarksValue)) : undefined;
    const durationValue = raw?.durationMinutes ?? raw?.duration_minutes;
    const durationMinutes = Number.isFinite(Number(durationValue)) ? Math.max(0, Number(durationValue)) : undefined;
    const styleNotesValue = raw?.styleNotes ?? raw?.style_notes;

    return {
      totalQuestions,
      totalMarks,
      durationMinutes,
      sections,
      difficultyMix,
      topics: normalisedTopics,
      questionTemplates,
      originalQuestions,
      styleNotes: typeof styleNotesValue === "string" ? styleNotesValue.trim().slice(0, 1000) : undefined,
      generatedNotes: true,
      topicSources: 1,
    };
  }

  private patternQuestionType(value: unknown): PatternQuestionType {
    const v = String(value ?? "").toLowerCase().replace(/[_\s]+/g, "-");
    if (v.includes("true") || v === "tf" || v.includes("boolean")) return "true-false";
    return "multiple-choice";
  }

  /**
   * Write study notes for one topic inferred from a past paper. A question
   * paper has no explanations, so the notes come from general subject
   * knowledge; callers label them as AI-written.
   */
  async generateStudyNotes(options: {
    topic: string;
    paperExcerpts?: string[];
    pattern?: ExamPattern | null;
    context?: string;
    subject?: string;
  }): Promise<string> {
    const excerpts = (options.paperExcerpts ?? [])
      .map((e) => (typeof e === "string" ? e.replace(/\s+/g, " ").trim() : ""))
      .filter(Boolean)
      .slice(0, 12)
      .map((e, i) => `${i + 1}. ${e}`)
      .join("\n");
    const patternBrief = examPatternBrief(options.pattern, { maxTemplates: 12, maxChars: 2400 });

    const prompt = `You are a patient tutor writing study notes for a regular student who finds textbooks and conventional classes hard to follow. Their goal is to understand the topic and pass the exam — not to become an expert. Explain clearly instead of piling on more content.

Topic: ${options.topic}
${options.subject ? `Course/file: ${options.subject}` : ""}
${options.context ? `Student's notes about the course: ${options.context}` : ""}

${
      patternBrief
        ? `HOW THIS COURSE'S EXAM ASKS QUESTIONS (use this to shape the "Exam focus" section, the worked examples and the wording students should recognise; do not add facts beyond accurate subject knowledge for this topic, and do not write a question list):\n${patternBrief}\n`
        : excerpts
        ? `The topic was inferred from these questions in a past paper. Use them only to judge what the exam expects; do not turn them into a question list:\n${excerpts}\n`
        : ""
    }
Write warm, clear Markdown in plain everyday English (roughly 500–800 words; include only what helps the student pass):
- "## The big idea" — explain the topic in 2–3 short sentences as if the student has never seen it before. Say what it is, why it matters, and what they will be able to do.
- "## A simple analogy" — one concrete, everyday analogy that makes the main idea click. Say where the analogy fits and where it stops fitting, so it does not mislead.
- "## What you must know" — the essential definitions, rules and formulas. Give the simple meaning first in one line, then the formal wording. Use a small table only when it makes comparisons clearer. Explain any technical word the first time it appears.
- "## Worked example" — 1–2 short exam-style examples worked step by step, showing the thinking. Start with the simplest possible case, then a typical exam one.
- "## Exam focus" — how this topic usually shows up in exams, matching this paper's question style when given (same command words, question patterns and traps), the words to look for in a question, and a simple approach or model answer.
- "## Common mistakes to avoid" — 2–4 mistakes regular students make, each with a quick fix.
- "## If you only remember 3 things" — three short takeaway sentences for last-minute revision.

Style rules:
- Short sentences, short paragraphs, and one idea at a time. Prefer concrete examples over abstract explanations.
- Cut anything that is not needed for the exam. Do not add advanced subtopics, extra theory, or long lists just to look complete.
- Use accurate general subject knowledge. Do not invent citations or references. Do not mention the past paper or these instructions. Do not write an exam question list.
- If the student's notes about the course give their level or exam goal, follow them.
- Use LaTeX between $ signs for formulas/equations and \\ce{} for chemical formulas.

Return a JSON object only: {"notes": "<the complete Markdown notes string>"}. No preamble, no code fences.`;

    const text = await this.executeWithFailover(prompt);
    return this.extractNotesMarkdown(text);
  }

  /**
   * Some providers force JSON mode, so notes may arrive either as raw Markdown
   * or as {"notes": "..."} / {"notes": [{section, content}]}.
   */
  private extractNotesMarkdown(text: string): string {
    const raw = text
      .trim()
      .replace(/^```(?:json|markdown|md)?\s*\n?/i, "")
      .replace(/\n?```$/, "")
      .trim();
    if (raw.startsWith("{") || raw.startsWith("[")) {
      try {
        const parsed = JSON.parse(raw);
        const value = Array.isArray(parsed)
          ? parsed
          : parsed?.notes ?? parsed?.markdown ?? parsed?.content ?? parsed?.text ?? parsed?.data?.notes;
        if (typeof value === "string") return this.cleanMarkdown(value);
        if (Array.isArray(value)) {
          const parts = value
            .map((item: any) => {
              if (typeof item === "string") return item.trim();
              if (!item || typeof item !== "object") return "";
              const section = [item.section, item.title, item.heading].find(
                (v) => typeof v === "string" && v.trim()
              );
              const content = [item.content, item.body, item.text, item.markdown].find(
                (v) => typeof v === "string" && v.trim()
              );
              if (!content) return "";
              return `${section ? `## ${section.trim()}\n\n` : ""}${content.trim()}`;
            })
            .filter(Boolean);
          if (parts.length) return parts.join("\n\n").trim();
        }
      } catch {
        // Not valid JSON — fall through and treat as raw Markdown.
      }
    }
    return this.cleanMarkdown(raw);
  }

  private cleanMarkdown(text: string): string {
    return text
      .trim()
      .replace(/^```(?:markdown|md)?\s*\n?/i, "")
      .replace(/\n?```$/, "")
      .trim();
  }

  /**
   * Split a document into study modules.
   *
   * The split itself is deterministic (see moduleSplitter.ts): every character
   * of the input lands in exactly one module. The AI is only asked to name
   * sections that have no heading, using a short excerpt of each, so output is
   * a few hundred tokens regardless of document size. If naming fails the
   * course is still created, with "Part N" titles.
   */
  async parseContentIntoModules(options: {
    content: string;
    context?: string;
    courseId: string;
    detectedHeadings?: HeadingHint[];
    headingDetectionMethod?: HeadingDetectionMethod;
    moduleLength?: ModuleLength;
    onProgress?: (progress: CourseProgress) => void;
  }): Promise<Array<{
    course_id: string;
    title: string;
    content: string;
    module_order: number;
    word_count: number;
    estimated_read_time: number;
  }>> {
    const method = options.headingDetectionMethod || "none";
    const baseLimits = MODULE_LENGTHS[options.moduleLength ?? "standard"];
    // A short handout would otherwise collapse into one or two modules: scale
    // the split to the text. Explicit short/long choices are honoured as chosen.
    const limits =
      options.moduleLength && options.moduleLength !== "standard"
        ? baseLimits
        : adaptiveLimits(options.content.length, baseLimits);
    const sections = splitIntoSections(options.content, options.detectedHeadings || [], method, limits);
    if (sections.length === 0) throw new Error("Document has no text content to split");

    const untitled = sections
      .map((s, i) => ({ index: i, content: s.content }))
      .filter((_, i) => !sections[i].title);
    options.onProgress?.({ kind: "split", modules: sections.length, untitled: untitled.length });

    let generated: string[] = [];
    if (untitled.length > 0) {
      try {
        generated = await this.generateSectionTitles(untitled.map((u) => u.content), options.context);
      } catch (error) {
        console.warn("⚠️  Section titling failed — using numbered titles:", error instanceof Error ? error.message : error);
      }
    }
    untitled.forEach((u, j) => {
      sections[u.index].title = generated[j] || `Part ${u.index + 1}`;
    });
    options.onProgress?.({ kind: "titled", modules: sections.length });

    const modules = sections.map((s, i) => {
      const words = s.content.split(/\s+/).filter(Boolean).length;
      return {
        course_id: options.courseId,
        title: s.title as string,
        content: s.content,
        module_order: i + 1,
        word_count: words,
        estimated_read_time: Math.max(1, Math.ceil(words / 200)),
      };
    });

    console.log(
      `✅ Split into ${modules.length} module(s) — headings: ${method}, ` +
      `AI-titled: ${untitled.length}, chars: ${options.content.length}`
    );
    return modules;
  }

  /** Ask the model for one short title per section, from an excerpt of each. */
  private async generateSectionTitles(contents: string[], context?: string): Promise<string[]> {
    const EXCERPT = 800;
    const excerpts = contents
      .map((c, i) => `SECTION ${i + 1}:\n${c.slice(0, EXCERPT).trim()}${c.length > EXCERPT ? " …" : ""}`)
      .join("\n\n");

    const prompt = `You are naming sections of a student's study notes.
${context ? `The student's notes about this course: ${context}\n` : ""}
Below are the opening lines of ${contents.length} consecutive section(s). Give each a short, specific title (2–8 words) describing its topic. Do not number the titles.

${excerpts}

Return a JSON object ONLY — no preamble, no markdown fences:
{ "titles": ["Title for section 1", ...] }
The "titles" array must contain exactly ${contents.length} string(s), in order.`;

    const parsed = this.parseAIResponse(await this.executeWithFailover(prompt));
    const titles = Array.isArray(parsed) ? parsed : parsed?.titles;
    if (!Array.isArray(titles)) throw new Error("Title response missing titles array");

    return contents.map((_, i) => {
      const t = typeof titles[i] === "string" ? titles[i].trim().replace(/^\d+[.):]\s+/, "").replace(/^["']+|["']+$/g, "").trim() : "";
      return t.slice(0, 120);
    });
  }

  // ── Cache helpers ────────────────────────────────────────────────────────

  private generateContentHash(options: GenerateQuestionsOptions): string {
    // FIX 2: Hash the FULL content, not just the first 1 K chars.
    // The old approach caused two problems:
    //   (a) Two different documents that share an intro paragraph return each other's cached questions.
    //   (b) Re-uploading the same document with minor differences at the start caused cache misses
    //       and wasted an API call for identical content.
    // MD5 of the full string is fast (<1 ms even for 200 K chars) and fixes both.
    const contentHash = createHash("md5").update(options.content).digest("hex");
    const patternKey = options.pattern
      ? createHash("md5").update(JSON.stringify(options.pattern)).digest("hex")
      : "";
    const avoidKey = options.avoidQuestions?.length
      ? createHash("md5").update(options.avoidQuestions.join("\n")).digest("hex")
      : "";
    const input = `${contentHash}-${options.difficulty}-${options.questionCount}-${options.questionTypes.join(",")}-${options.instructions ?? ""}-${options.patternMode ?? ""}-${patternKey}-${avoidKey}`;
    return createHash("md5").update(input).digest("hex");
  }

  private getCachedQuestions(hash: string): AIResponse | null {
    const entry = this.cache.get(hash);
    if (!entry) return null;
    if (Date.now() >= entry.expiresAt) { this.cache.delete(hash); return null; }
    return entry.data;
  }

  private setCachedQuestions(hash: string, response: AIResponse): void {
    this.cache.set(hash, { data: response, timestamp: Date.now(), expiresAt: Date.now() + 24 * 60 * 60 * 1000 });
  }

  private cleanupCache(): void {
    const now = Date.now();
    let n = 0;
    for (const [k, v] of this.cache.entries()) {
      if (now > v.expiresAt) { this.cache.delete(k); n++; }
    }
    if (n > 0) log.debug(`🧹 Cache cleanup: removed ${n} expired entries`);
  }

  private sleep(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms));
  }

  // ── Status / diagnostics ─────────────────────────────────────────────────

  private logProviderStatus(): void {
    console.log("📊 Provider status:");
    for (const [id, p] of this.providers) {
      const status = p.available ? "✅" : "❌";
      const cooldown = p.cooldownUntil ? ` (cooldown ${Math.ceil((p.cooldownUntil - Date.now()) / 1000)}s)` : "";
      console.log(`  ${status} [${id}] ${p.name} — ${p.requestCount}/${p.maxRequests} RPM${cooldown}`);
    }
  }

  public getProviderStatus(): Record<string, any> {
    const out: Record<string, any> = {};
    for (const [id, p] of this.providers) {
      out[id] = {
        name: p.name,
        available: p.available,
        requestsUsed: p.requestCount,
        maxRequests: p.maxRequests,
        priority: p.priority,
        costPerToken: p.costPerToken,
        maxContextTokens: p.maxTokens,
        cooldownUntil: p.cooldownUntil,
      };
    }
    return out;
  }

  public async healthCheck(): Promise<Record<string, boolean>> {
    console.log("🩺 Running provider health checks…");
    const results: Record<string, boolean> = {};
    console.log("🤖 Running AI Provider Health Checks...");

    for (const [id, provider] of this.providers) {
      try {
        await this.makeProviderRequest(id, 'Respond with valid JSON only: {"questions":[]}');
        results[id] = true;
        console.log(`  ✅ ${provider.name}`);
      } catch (err) {
        results[id] = false;
        console.log(`  ❌ ${provider.name}: ${err instanceof Error ? err.message : err}`);
      }
      await this.sleep(800);
    }

    return results;
  }
}

export const aiService = new MultiProviderAIService();
export type { GenerateQuestionsOptions, GeneratedQuestion, AIResponse };