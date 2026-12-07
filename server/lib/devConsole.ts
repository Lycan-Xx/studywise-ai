/**
 * The server's terminal interface: a start-up summary, check results, and
 * (in a local terminal) single-key shortcuts — press h for the list.
 */
import os from 'node:os';
import readline from 'node:readline';
import { readFileSync } from 'node:fs';
import type { Server } from 'node:http';
import { aiService } from '../services/AIService.js';
import { ocrModelChain } from '../services/ocr/OcrService.js';
import { c, print, getLogLevel, setLogLevel, logCounts, recentProblems, createLogger } from './logger.js';
import { requestStats, formatDuration } from './requestLog.js';
import { runStartupChecks, type CheckResult } from './startupChecks.js';
import { supabase } from './supabase.js';
import { sessionUsage, flushUsage } from './usage.js';

const log = createLogger('server');

function appVersion(): string {
  try {
    const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
    return pkg.version ?? '';
  } catch {
    return '';
  }
}

function networkAddress(): string | null {
  for (const addrs of Object.values(os.networkInterfaces())) {
    for (const a of addrs ?? []) {
      if (a.family === 'IPv4' && !a.internal) return a.address;
    }
  }
  return null;
}

function uptime(): string {
  const s = Math.floor((Date.now() - requestStats.startedAt) / 1000);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h ? `${h}h ${m}m` : m ? `${m}m ${s % 60}s` : `${s}s`;
}

const row = (label: string, value: string) => print(`  ${c.gray(label.padEnd(14))}${value}`);
const rule = (title: string) => print(`\n  ${c.bold(title)}`);

// ─── Banner ─────────────────────────────────────────────────────────────────

function providersSorted() {
  return Object.entries(aiService.getProviderStatus())
    .map(([id, p]: [string, any]) => ({ id, ...p }))
    .sort((a, b) => a.priority - b.priority || (a.costPerToken ?? 0) - (b.costPerToken ?? 0));
}

export function printBanner(port: number) {
  const env = process.env.NODE_ENV || 'development';
  const providers = providersSorted();
  const first = providers.find((p) => p.available);
  const net = networkAddress();

  print();
  print(`  ${c.bold(c.cyan('StudyWise API'))} ${c.gray(appVersion() ? `v${appVersion()}` : '')}  ${c.gray(env)}`);
  print(`  ${c.gray('─'.repeat(52))}`);
  row('Local', c.cyan(`http://localhost:${port}`));
  if (net) row('Network', `http://${net}:${port}`);
  row('Health', `http://localhost:${port}/health`);
  row('AI', `${providers.length} provider${providers.length === 1 ? '' : 's'}${first ? ` · first choice: ${first.name}` : ''}`);
  row('OCR', ocrModelChain().join(c.gray(' → ')));
  row('Scans', `up to ${process.env.INGEST_MAX_PAGES ?? 50} pages per upload`);
  row('Logs', `${getLogLevel()}${process.env.LOG_LEVEL ? '' : c.gray(' (LOG_LEVEL=debug for more)')}`);
}

// ─── Checks ─────────────────────────────────────────────────────────────────

const ICON: Record<CheckResult['status'], string> = {
  ok: c.green('✓'),
  warn: c.yellow('!'),
  fail: c.red('✗'),
  skip: c.gray('–'),
};

export function printChecks(results: CheckResult[]) {
  rule('Checks');
  for (const r of results) {
    const detail = r.status === 'fail' ? c.red(r.detail) : r.status === 'warn' ? c.yellow(r.detail) : r.status === 'skip' ? c.gray(r.detail) : r.detail;
    print(`  ${ICON[r.status]} ${r.label.padEnd(12)} ${detail}`);
    if (r.hint && (r.status === 'fail' || r.status === 'warn')) print(`  ${' '.repeat(15)}${c.gray('→ ' + r.hint)}`);
  }
  const bad = results.filter((r) => r.status === 'fail').length;
  const warn = results.filter((r) => r.status === 'warn').length;
  print();
  print(
    bad
      ? `  ${c.red(`${bad} problem${bad === 1 ? '' : 's'}`)}${warn ? c.yellow(`, ${warn} warning${warn === 1 ? '' : 's'}`) : ''} ${c.gray('— see above')}`
      : warn
        ? `  ${c.yellow(`${warn} warning${warn === 1 ? '' : 's'}`)} ${c.gray('— the server works, but see above')}`
        : `  ${c.green('All good.')}`
  );
}

export async function runAndPrintChecks() {
  if (process.env.STARTUP_CHECKS === 'false') return;
  const started = Date.now();
  print(c.gray(`\n  Checking database and API keys…`));
  try {
    const results = await runStartupChecks();
    printChecks(results);
    print(c.gray(`  (checked in ${formatDuration(Date.now() - started)})`));
  } catch (err) {
    log.error('Start-up checks failed to run:', err);
  }
}

// ─── Shortcut screens ───────────────────────────────────────────────────────

const SHORTCUTS: Array<[string, string]> = [
  ['s', 'status: uptime, requests, memory'],
  ['a', 'AI providers: ready, cooling down, usage'],
  ['u', 'AI usage and cost: today, 30 days, by feature, top users'],
  ['k', 'check database, migrations and API keys again'],
  ['e', 'recent warnings and errors'],
  ['d', 'debug logs on/off'],
  ['c', 'clear the screen'],
  ['enter', 'print a divider (mark a spot in the logs)'],
  ['q', 'quit  (or Ctrl+C)'],
];

function printHelp() {
  rule('Shortcuts');
  for (const [key, what] of SHORTCUTS) print(`  ${c.cyan(key.padEnd(7))}${what}`);
  print();
}

function printStatus() {
  const avg = requestStats.total ? requestStats.totalMs / requestStats.total : 0;
  const mem = process.memoryUsage();
  rule('Status');
  row('Uptime', uptime());
  row(
    'Requests',
    `${requestStats.total} total · ${c.green(`${requestStats.byClass['2xx'] ?? 0} ok`)} · ` +
      `${c.yellow(`${requestStats.byClass['4xx'] ?? 0} 4xx`)} · ${c.red(`${requestStats.byClass['5xx'] ?? 0} 5xx`)} · ` +
      `${requestStats.inFlight} in progress`
  );
  row('Avg time', requestStats.total ? formatDuration(avg) : '—');
  if (requestStats.slowest) {
    const s = requestStats.slowest;
    row('Slowest', `${s.method} ${s.path} → ${s.status} · ${formatDuration(s.ms)}`);
  }
  row('Memory', `${Math.round(mem.rss / 1048576)} MB (heap ${Math.round(mem.heapUsed / 1048576)} MB)`);
  const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
  row('Logged', `${plural(logCounts.warn, 'warning')} · ${plural(logCounts.error, 'error')}`);
  print();
}

function printProviders() {
  const now = Date.now();
  rule('AI providers (in the order they are tried)');
  print(c.gray(`  ${'#'.padEnd(3)}${'Provider'.padEnd(46)}${'State'.padEnd(18)}${'This minute'.padEnd(13)}Cost`));
  providersSorted().forEach((p, i) => {
    const cooling = p.cooldownUntil && p.cooldownUntil > now;
    const state = !p.available && !cooling
      ? c.red('disabled'.padEnd(18))
      : cooling
        ? c.yellow(`cooling ${Math.ceil((p.cooldownUntil - now) / 1000)}s`.padEnd(18))
        : c.green('ready'.padEnd(18));
    const name = String(p.name).length > 44 ? String(p.name).slice(0, 43) + '…' : String(p.name);
    print(`  ${String(i + 1).padEnd(3)}${name.padEnd(46)}${state}${`${p.requestsUsed}/${p.maxRequests}`.padEnd(13)}${p.costPerToken ? 'paid' : c.gray('free')}`);
  });
  print();
}

const usd = (v: unknown) => {
  const n = Number(v ?? 0);
  return n === 0 ? '$0' : n < 0.01 ? `$${n.toFixed(4)}` : `$${n.toFixed(2)}`;
};

async function printUsage() {
  await flushUsage(); // include this session's latest calls
  rule('AI usage');
  print(c.gray('  Paid = what was charged · List = the same calls at paid prices (free tiers included)'));
  row(
    'This session',
    `${sessionUsage.calls} calls${sessionUsage.failed ? ` (${sessionUsage.failed} failed)` : ''} · paid ${usd(sessionUsage.costUsd)} · list ${usd(sessionUsage.listCostUsd)}`
  );

  const since = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);
  const [daily, features, users] = await Promise.all([
    supabase.from('usage_daily').select('day, calls, cost_usd, list_cost_usd, users').gte('day', since(30)),
    supabase.from('usage_by_feature').select('*').order('list_cost_usd', { ascending: false }),
    supabase
      .from('usage_by_user')
      .select('email, actions, cost_usd_30d, list_cost_usd_30d')
      .order('list_cost_usd_30d', { ascending: false, nullsFirst: false })
      .limit(5),
  ]);
  if (daily.error) {
    print(c.yellow(`  Usage log not available: ${daily.error.message}`));
    print(c.gray('  → Apply supabase/migrations/20261208090000_ai_usage_log.sql'));
    print();
    return;
  }
  const today = new Date().toISOString().slice(0, 10);
  const sum = (rows: any[], k: string) => rows.reduce((t, r) => t + Number(r[k] ?? 0), 0);
  const all = daily.data ?? [];
  const todays = all.filter((r: any) => String(r.day) === today);
  row('Today', `${sum(todays, 'calls')} calls · paid ${usd(sum(todays, 'cost_usd'))} · list ${usd(sum(todays, 'list_cost_usd'))}`);
  row('Last 30 days', `${sum(all, 'calls')} calls · paid ${usd(sum(all, 'cost_usd'))} · list ${usd(sum(all, 'list_cost_usd'))}`);

  if (features.data?.length) {
    print();
    print(c.gray(`  ${'Feature'.padEnd(18)}${'Actions'.padEnd(9)}${'Paid'.padEnd(10)}${'List'.padEnd(10)}List per action`));
    for (const f of features.data as any[]) {
      print(`  ${String(f.feature).padEnd(18)}${String(f.actions).padEnd(9)}${usd(f.cost_usd).padEnd(10)}${usd(f.list_cost_usd).padEnd(10)}${usd(f.list_cost_per_action)}`);
    }
  }
  if (users.data?.length) {
    print();
    print(c.gray(`  ${'Top users, 30 days'.padEnd(36)}${'Actions'.padEnd(9)}${'Paid'.padEnd(10)}List`));
    for (const u of users.data as any[]) {
      const who = String(u.email ?? '(deleted user)');
      const name = who.length > 34 ? who.slice(0, 33) + '…' : who;
      print(`  ${name.padEnd(36)}${String(u.actions).padEnd(9)}${usd(u.cost_usd_30d).padEnd(10)}${usd(u.list_cost_usd_30d)}`);
    }
  }
  print();
}

function printRecentProblems() {
  rule(`Recent warnings and errors (${recentProblems.length})`);
  if (!recentProblems.length) print(c.gray('  None so far.'));
  for (const p of recentProblems.slice(-15)) {
    const lvl = p.level === 'error' ? c.red('ERROR') : c.yellow('WARN ');
    print(`  ${c.gray(p.time.toTimeString().slice(0, 8))}  ${lvl}  ${c.magenta(p.scope.padEnd(8))} ${p.text}`);
  }
  print();
}

// ─── Keyboard + shutdown ────────────────────────────────────────────────────

let shuttingDown = false;
export function shutdown(server: Server, reason: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  if (process.stdin.isTTY && process.stdin.isRaw) process.stdin.setRawMode(false);
  log.info(`Shutting down (${reason})…`);
  // Save buffered usage rows before exiting
  void flushUsage().finally(() => server.close(() => process.exit(0)));
  setTimeout(() => process.exit(0), 3000).unref(); // don't wait forever for open connections
}

/** Handle one shortcut. Exported for tests. */
export function handleKey(name: string, server: Server): boolean {
  switch (name) {
    case 'h':
    case '?':
      printHelp();
      return true;
    case 's':
      printStatus();
      return true;
    case 'a':
      printProviders();
      return true;
    case 'u':
      void printUsage().catch((err) => log.error('Usage report failed:', err));
      return true;
    case 'k':
      void runAndPrintChecks().then(() => print());
      return true;
    case 'e':
      printRecentProblems();
      return true;
    case 'd': {
      const next = getLogLevel() === 'debug' ? 'info' : 'debug';
      setLogLevel(next);
      print(`  ${c.gray('Debug logs')} ${next === 'debug' ? c.green('on') : c.yellow('off')}`);
      return true;
    }
    case 'c':
      process.stdout.write('\x1b[2J\x1b[3J\x1b[H');
      print(c.gray('  Screen cleared · press h for shortcuts'));
      return true;
    case 'return':
    case 'enter':
      print(c.gray(`  ${'─'.repeat(20)} ${new Date().toTimeString().slice(0, 8)} ${'─'.repeat(20)}`));
      return true;
    case 'q':
      shutdown(server, 'q pressed');
      return true;
    default:
      return false;
  }
}

export function interactiveEnabled(): boolean {
  return (
    !!process.stdin.isTTY &&
    !!process.stdout.isTTY &&
    process.env.NODE_ENV !== 'production' &&
    process.env.INTERACTIVE !== 'false'
  );
}

export function startKeyboard(server: Server) {
  readline.emitKeypressEvents(process.stdin);
  process.stdin.setRawMode(true);
  process.stdin.resume();
  process.stdin.on('keypress', (_str, key) => {
    if (!key) return;
    if (key.ctrl && (key.name === 'c' || key.name === 'd')) return shutdown(server, 'Ctrl+C');
    if (key.ctrl || key.meta) return;
    handleKey(key.name ?? _str, server);
  });
  print(c.gray(`\n  Press ${c.cyan('h')} for shortcuts\n`));
}

export function installShutdownHandlers(server: Server) {
  process.on('SIGINT', () => shutdown(server, 'SIGINT'));
  process.on('SIGTERM', () => shutdown(server, 'SIGTERM')); // Render sends this on deploys
}
