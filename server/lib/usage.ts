/**
 * Records every AI call (tokens, cost, latency) against the user and feature
 * that caused it, in public.ai_usage_log.
 *
 * Who and why come from a per-request context (AsyncLocalStorage), opened by
 * the auth middleware for each API request and by background jobs with
 * `runWithUsage`, so AI code doesn't need user ids passed through it. Rows are
 * buffered and written in the background: logging never slows down or fails a
 * request.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { supabase } from './supabase.js';
import { listCost } from './pricing.js';
import { createLogger } from './logger.js';

const log = createLogger('usage');

export type UsageFeature =
  | 'course_creation'
  | 'course_rebuild'
  | 'course_sources'
  | 'test_generation'
  | 'exam_generation'
  | 'analysis'
  | 'formatting'
  | 'study_view'
  | 'ocr'
  | 'other';

export interface UsageContext {
  userId?: string;
  feature: UsageFeature;
  /** Groups the calls made for one user action */
  requestId: string;
  courseId?: string;
  testId?: string;
}

const store = new AsyncLocalStorage<UsageContext>();

export function runWithUsage<T>(ctx: Omit<UsageContext, 'requestId'> & { requestId?: string }, fn: () => T): T {
  return store.run({ ...ctx, requestId: ctx.requestId ?? randomUUID() }, fn);
}

export function usageContext(): UsageContext | undefined {
  return store.getStore();
}

/** The feature an API request belongs to, from its method and route. */
export function featureForRoute(method: string, path: string): UsageFeature {
  if (method === 'POST' && /\/courses\/generate$/.test(path)) return 'course_creation';
  if (method === 'POST' && /\/courses\/[^/]+\/(retry|rebuild)$/.test(path)) return 'course_rebuild';
  if (method === 'POST' && /\/courses\/[^/]+\/sources$/.test(path)) return 'course_sources';
  if (/\/test\/generate$/.test(path)) return 'test_generation';
  if (/\/exam\/generate$/.test(path)) return 'exam_generation';
  if (/\/insights\/request$|\/submit$/.test(path)) return 'analysis';
  if (/\/study$/.test(path)) return 'study_view';
  if (/\/ingest\//.test(path)) return 'ocr';
  if (/\/modules$/.test(path)) return 'formatting';
  return 'other';
}

/**
 * Providers whose calls cost nothing today (free tier). Their list price is
 * still logged. Override with AI_FREE_PROVIDERS (comma separated) once a key
 * moves to a paid plan.
 */
function freeProviders(): Set<string> {
  return new Set((process.env.AI_FREE_PROVIDERS ?? 'gemini,groq,cerebras').split(',').map((s) => s.trim()).filter(Boolean));
}

export interface AiCall {
  provider: string;
  model: string;
  inputTokens?: number;
  outputTokens?: number;
  /** Exact cost reported by the provider (OpenRouter), if any */
  reportedCostUsd?: number;
  latencyMs: number;
  ok: boolean;
  error?: string;
}

interface Row {
  user_id: string | null;
  feature: string;
  request_id: string | null;
  course_id: string | null;
  test_id: string | null;
  provider: string;
  model: string;
  input_tokens: number;
  output_tokens: number;
  cost_usd: number;
  list_cost_usd: number | null;
  latency_ms: number;
  ok: boolean;
  error: string | null;
}

const queue: Row[] = [];
let flushTimer: NodeJS.Timeout | null = null;
let disabled = false;

/** Running totals since start-up, for the console. */
export const sessionUsage = { calls: 0, failed: 0, costUsd: 0, listCostUsd: 0 };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const uuidOrNull = (v?: string) => (v && UUID.test(v) ? v : null);

export function recordAiCall(call: AiCall) {
  const ctx = store.getStore();
  const inTok = Math.max(0, Math.round(call.inputTokens ?? 0));
  const outTok = Math.max(0, Math.round(call.outputTokens ?? 0));
  const list = listCost(call.provider, call.model, inTok, outTok);
  const cost =
    typeof call.reportedCostUsd === 'number'
      ? call.reportedCostUsd
      : freeProviders().has(call.provider)
        ? 0
        : (list ?? 0);

  sessionUsage.calls++;
  if (!call.ok) sessionUsage.failed++;
  sessionUsage.costUsd += cost;
  sessionUsage.listCostUsd += list ?? 0;

  if (disabled) return;
  queue.push({
    user_id: uuidOrNull(ctx?.userId),
    feature: ctx?.feature ?? 'other',
    request_id: uuidOrNull(ctx?.requestId),
    course_id: uuidOrNull(ctx?.courseId),
    test_id: uuidOrNull(ctx?.testId),
    provider: call.provider,
    model: call.model,
    input_tokens: inTok,
    output_tokens: outTok,
    cost_usd: Number(cost.toFixed(8)),
    list_cost_usd: list === null ? null : Number(list.toFixed(8)),
    latency_ms: Math.round(call.latencyMs),
    ok: call.ok,
    error: call.error ? call.error.slice(0, 300) : null,
  });
  if (queue.length >= 25) void flushUsage();
  else if (!flushTimer) flushTimer = setTimeout(() => void flushUsage(), 3000);
}

export async function flushUsage(): Promise<void> {
  if (flushTimer) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
  if (!queue.length || disabled) return;
  const rows = queue.splice(0, queue.length);
  const { error } = await supabase.from('ai_usage_log').insert(rows);
  if (!error) return;
  if (['42P01', 'PGRST205'].includes((error as any).code) || /ai_usage_log/.test(error.message ?? '')) {
    disabled = true;
    log.warn('ai_usage_log table missing: usage tracking is off until migration 20261208090000_ai_usage_log.sql is applied');
  } else {
    log.warn(`Could not save ${rows.length} usage row(s): ${error.message}`);
  }
}
