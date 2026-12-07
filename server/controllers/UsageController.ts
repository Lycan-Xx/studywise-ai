import type { Request, Response } from 'express';
import { supabase } from '../lib/supabase.js';
import { flushUsage } from '../lib/usage.js';
import { createLogger } from '../lib/logger.js';

const log = createLogger('usage');

interface Row {
  created_at: string;
  feature: string;
  cost_usd: number | string | null;
  list_cost_usd: number | string | null;
  input_tokens: number | null;
  output_tokens: number | null;
  ok: boolean;
}

interface Totals {
  requests: number;
  failed: number;
  costUsd: number;
  listCostUsd: number;
  inputTokens: number;
  outputTokens: number;
}

const empty = (): Totals => ({ requests: 0, failed: 0, costUsd: 0, listCostUsd: 0, inputTokens: 0, outputTokens: 0 });

function add(t: Totals, r: Row) {
  t.requests++;
  if (!r.ok) t.failed++;
  t.costUsd += Number(r.cost_usd) || 0;
  t.listCostUsd += Number(r.list_cost_usd) || 0;
  t.inputTokens += r.input_tokens ?? 0;
  t.outputTokens += r.output_tokens ?? 0;
}

/** Supabase returns at most 1,000 rows per request: read in pages */
async function allRows(userId: string): Promise<Row[]> {
  const PAGE = 1000;
  const rows: Row[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabase
      .from('ai_usage_log')
      .select('created_at, feature, cost_usd, list_cost_usd, input_tokens, output_tokens, ok')
      .eq('user_id', userId)
      .order('created_at', { ascending: false })
      .range(from, from + PAGE - 1);
    if (error) throw error;
    rows.push(...((data ?? []) as Row[]));
    if (!data || data.length < PAGE) return rows;
  }
}

export class UsageController {
  /**
   * GET /api/user/usage: the signed-in user's own AI usage and its cost.
   * Totals for today, the last 30 days and all time, and the last 30 days by feature.
   */
  static async getMyUsage(req: Request, res: Response) {
    try {
      await flushUsage(); // include calls made in the last few seconds
      const rows = await allRows(req.user!.id);

      const now = Date.now();
      const startOfToday = new Date();
      startOfToday.setUTCHours(0, 0, 0, 0);
      const monthAgo = now - 30 * 24 * 3600 * 1000;

      const totals = { today: empty(), last30Days: empty(), allTime: empty() };
      const byFeature = new Map<string, Totals>();
      for (const r of rows) {
        const at = new Date(r.created_at).getTime();
        add(totals.allTime, r);
        if (at >= monthAgo) {
          add(totals.last30Days, r);
          if (!byFeature.has(r.feature)) byFeature.set(r.feature, empty());
          add(byFeature.get(r.feature)!, r);
        }
        if (at >= startOfToday.getTime()) add(totals.today, r);
      }

      res.json({
        totals,
        byFeature: [...byFeature.entries()]
          .map(([feature, t]) => ({ feature, ...t }))
          .sort((a, b) => b.listCostUsd - a.listCostUsd || b.requests - a.requests),
        lastUsedAt: rows[0]?.created_at ?? null,
      });
    } catch (error: any) {
      // Before the usage migration is applied the table doesn't exist
      if (error?.code === '42P01' || error?.code === 'PGRST205') {
        return res.json({ totals: null, byFeature: [], lastUsedAt: null, unavailable: true });
      }
      log.error('Could not load usage:', error?.message ?? error);
      res.status(500).json({ error: 'Internal Server Error', message: 'Could not load your usage.' });
    }
  }
}
