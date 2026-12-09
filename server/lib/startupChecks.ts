/**
 * Checks run after the server starts (and again with the `k` shortcut):
 * database connection and key, migrations, and each configured AI key.
 * Only free metadata endpoints are called — never a paid AI request.
 * Disable with STARTUP_CHECKS=false.
 */
import { supabase } from './supabase.js';

export type CheckStatus = 'ok' | 'warn' | 'fail' | 'skip';
export interface CheckResult {
  label: string;
  status: CheckStatus;
  detail: string;
  /** What to do about it */
  hint?: string;
}

const TIMEOUT_MS = 8000;

async function getJson(url: string, headers: Record<string, string>): Promise<{ status: number; body: any }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url, { headers, signal: controller.signal });
    const text = await res.text();
    let body: any = text;
    try {
      body = JSON.parse(text);
    } catch {
      // keep text
    }
    return { status: res.status, body };
  } catch (err: any) {
    return { status: 0, body: err?.name === 'AbortError' ? 'timed out' : err?.message || String(err) };
  } finally {
    clearTimeout(timer);
  }
}

function errorText(body: any): string {
  const msg = body?.error?.message ?? body?.message ?? body?.error ?? body;
  return String(typeof msg === 'string' ? msg : JSON.stringify(msg))
    // Some APIs echo part of the key back ("Your api key: ****3055"); keep key fragments out of logs
    .replace(/your api key:?\s*\S+\s*/gi, '')
    .replace(/\*{2,}[A-Za-z0-9_-]{1,12}/g, '****')
    .replace(/\s*\(request[_ ]id:[^)]*\)/gi, '')
    .trim()
    .slice(0, 120);
}

function keyOf(name: string): string | undefined {
  const v = process.env[name];
  return v && !v.startsWith('your_') ? v : undefined;
}

// ─── Database ───────────────────────────────────────────────────────────────

function projectRef(url?: string) {
  try {
    return url ? new URL(url).hostname.split('.')[0] : undefined;
  } catch {
    return undefined;
  }
}

/** Explain an "Invalid API key" without printing any key material. */
function diagnoseSupabaseKey(): string | undefined {
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY ?? '';
  const parts = key.split('.');
  if (parts.length !== 3) {
    return key.startsWith('sb_publishable_')
      ? 'SUPABASE_SERVICE_ROLE_KEY holds a publishable key; the server needs the secret key'
      : undefined;
  }
  try {
    const claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString());
    if (claims.ref && claims.ref !== projectRef(process.env.SUPABASE_URL)) {
      return 'the service-role key belongs to a different Supabase project than SUPABASE_URL';
    }
    if (claims.role && claims.role !== 'service_role') {
      return `SUPABASE_SERVICE_ROLE_KEY holds the "${claims.role}" key, not the service_role key`;
    }
    if (claims.exp && claims.exp * 1000 < Date.now()) return 'the service-role key has expired';
  } catch {
    // not decodable — fall through
  }
  return 'the key was rotated or legacy JWT keys are disabled for this project';
}

const isMissing = (error: any) =>
  !!error && (['42P01', '42703', 'PGRST204', 'PGRST205'].includes(error.code) || /does not exist|could not find/i.test(error.message ?? ''));

async function exists(table: string, column = '*'): Promise<boolean | 'error'> {
  // A GET (not head) so the error body — and its code — comes back
  const { error } = await supabase.from(table).select(column === '*' ? '*' : column).limit(1);
  if (!error) return true;
  return isMissing(error) ? false : 'error';
}

const CORE_TABLES = ['courses', 'modules', 'tests', 'questions', 'user_answers', 'test_results', 'user_profiles', 'course_performance', 'module_performance'];

const MIGRATIONS: Array<{ file: string; checks: Array<[string, string]> }> = [
  { file: '20261207120000_unify_user_profiles.sql', checks: [['user_profiles', 'learning_goal']] },
  {
    file: '20261207120100_link_exams_to_courses.sql',
    checks: [['tests', 'course_id'], ['tests', 'is_exam'], ['test_results', 'course_id']],
  },
  { file: '20261207130000_ingest_jobs.sql', checks: [['ingest_jobs', 'id'], ['ingest_pages', 'page_number']] },
  { file: '20261208090000_ai_usage_log.sql', checks: [['ai_usage_log', 'list_cost_usd']] },
  {
    file: '20261208090100_study_quality.sql',
    checks: [['modules', 'format_status'], ['test_results', 'insights_status'], ['user_answers', 'flagged']],
  },
  { file: '20261209090000_course_settings.sql', checks: [['courses', 'module_length'], ['course_rebuilds', 'id']] },
  { file: '20261209100000_rebuild_resets_scores.sql', checks: [['course_rebuilds', 'results_deleted']] },
  { file: '20261210090000_course_sources.sql', checks: [['course_sources', 'id'], ['modules', 'source_id']] },
];

async function checkDatabase(): Promise<CheckResult[]> {
  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
    return [{ label: 'Database', status: 'fail', detail: 'SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY not set', hint: 'Add them to .env' }];
  }

  const { error, status } = await supabase.from('courses').select('id').limit(1);
  if (status === 401 || status === 403 || (error && /invalid api key|jwt|unauthor/i.test(`${error.message} ${(error as any).hint ?? ''}`))) {
    return [
      {
        label: 'Database',
        status: 'fail',
        detail: `key rejected — ${diagnoseSupabaseKey()}`,
        hint: 'Copy the service_role (secret) key from Supabase → Project Settings → API Keys of the project in SUPABASE_URL',
      },
    ];
  }
  if (error && !isMissing(error)) {
    return [{ label: 'Database', status: 'fail', detail: `cannot query (HTTP ${status}): ${error.message || error.code || 'no details'}`.slice(0, 140) }];
  }

  const results: CheckResult[] = [];
  const tables = await Promise.all(CORE_TABLES.map(async (t) => [t, await exists(t)] as const));
  const missingTables = tables.filter(([, ok]) => ok === false).map(([t]) => t);
  results.push(
    missingTables.length
      ? { label: 'Database', status: 'fail', detail: `connected, but missing: ${missingTables.join(', ')}`, hint: 'Apply the schema in docs/studywise_complete_schema.sql' }
      : { label: 'Database', status: 'ok', detail: `connected · ${CORE_TABLES.length} tables/views present` }
  );

  const pending: string[] = [];
  for (const m of MIGRATIONS) {
    const checks = await Promise.all(m.checks.map(([t, col]) => exists(t, col)));
    if (checks.some((ok) => ok === false)) pending.push(m.file);
  }
  results.push(
    pending.length
      ? {
          label: 'Migrations',
          status: 'warn',
          detail: `${MIGRATIONS.length - pending.length}/${MIGRATIONS.length} applied · missing ${pending.join(', ')}`,
          hint: 'Run the missing files from supabase/migrations in the Supabase SQL Editor, in order',
        }
      : { label: 'Migrations', status: 'ok', detail: `${MIGRATIONS.length}/${MIGRATIONS.length} recent migrations applied` }
  );
  return results;
}

// ─── AI providers ───────────────────────────────────────────────────────────

async function checkGemini(): Promise<CheckResult> {
  const key = keyOf('GEMINI_API_KEY');
  if (!key) return { label: 'Gemini', status: 'skip', detail: 'GEMINI_API_KEY not set (free tier; also the default OCR model)' };
  const r = await getJson('https://generativelanguage.googleapis.com/v1beta/models?pageSize=1', { 'x-goog-api-key': key });
  return r.status === 200
    ? { label: 'Gemini', status: 'ok', detail: 'key works' }
    : { label: 'Gemini', status: 'fail', detail: `key rejected (${r.status || 'network'}: ${errorText(r.body)})`, hint: 'Create a key at aistudio.google.com/apikey' };
}

async function checkOpenRouter(): Promise<CheckResult> {
  const key = keyOf('OPENROUTER_API_KEY');
  if (!key) return { label: 'OpenRouter', status: 'skip', detail: 'OPENROUTER_API_KEY not set' };
  const auth = { Authorization: `Bearer ${key}` };
  const r = await getJson('https://openrouter.ai/api/v1/key', auth);
  if (r.status !== 200) {
    return {
      label: 'OpenRouter',
      status: 'fail',
      detail: `key rejected (${r.status || 'network'}: ${errorText(r.body)})`,
      hint: 'Create a new key at openrouter.ai/settings/keys (on the account with your credit)',
    };
  }
  const credits = await getJson('https://openrouter.ai/api/v1/credits', auth);
  const total = Number(credits.body?.data?.total_credits);
  const used = Number(credits.body?.data?.total_usage);
  if (credits.status === 200 && Number.isFinite(total) && Number.isFinite(used)) {
    const left = total - used;
    return {
      label: 'OpenRouter',
      status: left < 1 ? 'warn' : 'ok',
      detail: `key works · $${left.toFixed(2)} credit left of $${total.toFixed(2)}`,
      hint: left < 1 ? 'Paid models stop when credit runs out; free models keep working' : undefined,
    };
  }
  const usage = Number(r.body?.data?.usage);
  return { label: 'OpenRouter', status: 'ok', detail: `key works${Number.isFinite(usage) ? ` · $${usage.toFixed(2)} used` : ''}` };
}

async function checkDeepSeek(): Promise<CheckResult> {
  const key = keyOf('DEEPSEEK_API_KEY');
  if (!key) return { label: 'DeepSeek', status: 'skip', detail: 'DEEPSEEK_API_KEY not set' };
  const r = await getJson('https://api.deepseek.com/user/balance', { Authorization: `Bearer ${key}` });
  if (r.status !== 200) return { label: 'DeepSeek', status: 'fail', detail: `key rejected (${r.status || 'network'}: ${errorText(r.body)})` };
  const info = r.body?.balance_infos?.[0];
  const balance = info ? `${Number(info.total_balance).toFixed(2)} ${info.currency}` : 'unknown';
  return r.body?.is_available === false
    ? { label: 'DeepSeek', status: 'warn', detail: `key works · balance ${balance} (not enough to use)`, hint: 'Top up at platform.deepseek.com' }
    : { label: 'DeepSeek', status: 'ok', detail: `key works · balance ${balance}` };
}

async function checkOpenAICompatible(label: string, envName: string, url: string): Promise<CheckResult> {
  const key = keyOf(envName);
  if (!key) return { label, status: 'skip', detail: `${envName} not set (free tier available)` };
  const r = await getJson(url, { Authorization: `Bearer ${key}` });
  return r.status === 200
    ? { label, status: 'ok', detail: 'key works' }
    : { label, status: 'fail', detail: `key rejected (${r.status || 'network'}: ${errorText(r.body)})` };
}

// ─── Client-bundle safety ───────────────────────────────────────────────────

function checkPublicSecrets(): CheckResult | null {
  const leaking = Object.keys(process.env).filter(
    (k) => k.startsWith('VITE_') && k !== 'VITE_SUPABASE_ANON_KEY' && /KEY|SECRET|TOKEN|PASSWORD|SERVICE_ROLE/.test(k) && process.env[k]
  );
  return leaking.length
    ? {
        label: 'Secrets',
        status: 'warn',
        detail: `${leaking.join(', ')} would be published in the website's JavaScript`,
        hint: 'Delete these VITE_ copies (the server uses the un-prefixed names); the client build refuses to run while they exist',
      }
    : null;
}

export async function runStartupChecks(): Promise<CheckResult[]> {
  const [db, ...ai] = await Promise.all([
    checkDatabase(),
    checkGemini(),
    checkOpenRouter(),
    checkDeepSeek(),
    checkOpenAICompatible('Groq', 'GROQ_API_KEY', 'https://api.groq.com/openai/v1/models'),
    checkOpenAICompatible('Cerebras', 'CEREBRAS_API_KEY', 'https://api.cerebras.ai/v1/models'),
  ]);
  const secrets = checkPublicSecrets();
  return [...db, ...ai, ...(secrets ? [secrets] : [])];
}
