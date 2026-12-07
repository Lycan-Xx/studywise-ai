/**
 * List prices for the AI models we call, used to log what each call costs.
 *
 * Prices come from OpenRouter's public model list (free, no key), refreshed at
 * start-up and daily. Models used through a free tier (Gemini, Groq, Cerebras)
 * are priced at the equivalent paid model, so usage reports show what the app
 * would cost once free tiers no longer cover it. The table below is the
 * fallback when OpenRouter can't be reached (prices checked Dec 2026).
 */

export interface Price {
  /** USD per million input tokens */
  inPerM: number;
  /** USD per million output tokens */
  outPerM: number;
}

/** Our "provider:model" → the OpenRouter id whose price applies */
const EQUIVALENT: Record<string, string> = {
  'gemini:gemini-2.5-flash-lite': 'google/gemini-2.5-flash-lite',
  'groq:llama-3.1-8b-instant': 'meta-llama/llama-3.1-8b-instruct',
  'groq:llama-3.3-70b-versatile': 'meta-llama/llama-3.3-70b-instruct',
  'groq:llama-4-scout-17b-16e-instruct': 'meta-llama/llama-4-scout',
  'cerebras:llama3.3-70b': 'meta-llama/llama-3.3-70b-instruct',
  'deepseek:deepseek-v4-flash': 'deepseek/deepseek-v4-flash',
};

const FALLBACK: Record<string, Price> = {
  'deepseek/deepseek-v4-flash': { inPerM: 0.09, outPerM: 0.18 },
  'google/gemini-2.5-flash-lite': { inPerM: 0.1, outPerM: 0.4 },
  'meta-llama/llama-3.1-8b-instruct': { inPerM: 0.05, outPerM: 0.08 },
  'meta-llama/llama-3.3-70b-instruct': { inPerM: 0.59, outPerM: 0.79 },
  'meta-llama/llama-4-scout': { inPerM: 0.1, outPerM: 0.3 },
  // Not on OpenRouter any more; Google's own paid price
  'google/gemini-2.5-flash': { inPerM: 0.3, outPerM: 2.5 },
};
EQUIVALENT['gemini:gemini-2.5-flash'] = 'google/gemini-2.5-flash';

const live = new Map<string, Price>();
let lastRefresh = 0;

export async function refreshPrices(): Promise<number> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetch('https://openrouter.ai/api/v1/models', { signal: controller.signal });
    if (!res.ok) return 0;
    const { data } = (await res.json()) as { data: Array<{ id: string; pricing?: { prompt?: string; completion?: string } }> };
    for (const m of data ?? []) {
      const inTok = Number(m.pricing?.prompt);
      const outTok = Number(m.pricing?.completion);
      if (Number.isFinite(inTok) && Number.isFinite(outTok) && inTok >= 0 && outTok >= 0) {
        live.set(m.id, { inPerM: inTok * 1e6, outPerM: outTok * 1e6 });
      }
    }
    lastRefresh = Date.now();
    return live.size;
  } catch {
    return 0;
  } finally {
    clearTimeout(timer);
  }
}

/** Start the daily refresh (doesn't keep the process alive). */
export function startPriceRefresh() {
  void refreshPrices();
  setInterval(() => void refreshPrices(), 24 * 60 * 60 * 1000).unref();
}

export function pricesUpdatedAt(): number {
  return lastRefresh;
}

export function priceFor(provider: string, model: string): Price | undefined {
  const id = provider === 'openrouter' ? model.replace(/:free$/, '') : EQUIVALENT[`${provider}:${model}`];
  if (id) return live.get(id) ?? FALLBACK[id];
  // Google's own API uses the same model names as OpenRouter's google/… ids
  if (provider === 'gemini') return live.get(`google/${model}`);
  return undefined;
}

/** What a call costs at list price, or null when the model has no known price. */
export function listCost(provider: string, model: string, inputTokens = 0, outputTokens = 0): number | null {
  const p = priceFor(provider, model);
  if (!p) return null;
  return (inputTokens * p.inPerM + outputTokens * p.outPerM) / 1e6;
}
