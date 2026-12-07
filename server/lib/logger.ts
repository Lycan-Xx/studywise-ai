/**
 * Structured, readable server logs.
 *
 *   04:44:30  INFO   ai       Request successful via DeepSeek V4 Flash
 *   04:44:31  WARN   http     POST /api/courses/generate → 503 · 12.4 s
 *
 * - Every line: time, level, source (which part of the server), message.
 * - Colours only on a real terminal (plain text on Render / when piped;
 *   NO_COLOR disables, FORCE_COLOR enables).
 * - LOG_LEVEL=debug|info|warn|error (default info); `d` toggles debug live.
 * - installConsoleBridge() routes existing console.* calls through here, so
 *   old log lines get the same format; the source is taken from the file
 *   that logged, and leading emoji are turned into a level.
 */
import { inspect } from 'node:util';

export type Level = 'debug' | 'info' | 'warn' | 'error';
const ORDER: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 };

const useColor =
  !process.env.NO_COLOR && (!!process.env.FORCE_COLOR || (!!process.stdout.isTTY && process.env.TERM !== 'dumb'));

const ansi = (open: number, close: number) => (s: string) => (useColor ? `\x1b[${open}m${s}\x1b[${close}m` : s);
export const c = {
  bold: ansi(1, 22),
  dim: ansi(2, 22),
  red: ansi(31, 39),
  green: ansi(32, 39),
  yellow: ansi(33, 39),
  blue: ansi(34, 39),
  magenta: ansi(35, 39),
  cyan: ansi(36, 39),
  gray: ansi(90, 39),
};
export const colorEnabled = useColor;

const BADGE: Record<Level, string> = {
  debug: c.gray('DEBUG'),
  info: c.cyan('INFO '),
  warn: c.yellow('WARN '),
  error: c.red('ERROR'),
};

let threshold: Level = (['debug', 'info', 'warn', 'error'] as Level[]).includes(process.env.LOG_LEVEL as Level)
  ? (process.env.LOG_LEVEL as Level)
  : 'info';

export function getLogLevel(): Level {
  return threshold;
}
export function setLogLevel(level: Level) {
  threshold = level;
}

// ─── Recent problems (for the `e` shortcut) and counters ────────────────────

export interface LogEntry {
  time: Date;
  level: Level;
  scope: string;
  text: string;
}
const RECENT_MAX = 30;
export const recentProblems: LogEntry[] = [];
export const logCounts: Record<Level, number> = { debug: 0, info: 0, warn: 0, error: 0 };

// ─── Formatting ─────────────────────────────────────────────────────────────

const SCOPE_WIDTH = 8;

function timeOf(d: Date) {
  return d.toTimeString().slice(0, 8);
}

function formatArgs(args: unknown[]): string {
  return args
    .map((a) => {
      if (typeof a === 'string') return a;
      if (a instanceof Error) {
        return threshold === 'debug' || !a.stack ? (a.stack ?? a.message) : `${a.name}: ${a.message}`;
      }
      return inspect(a, { depth: 4, colors: useColor, breakLength: 110, compact: 3 });
    })
    .join(' ');
}

/** Leading emoji and what level they imply (❌ → error, ⚠️ → warn, …) */
const EMOJI_PREFIX = /^(?:[\p{Extended_Pictographic}\u{FE0F}\u{200D}\u{20E3}]+\s*)+/u;
const ERROR_EMOJI = /^\s*(❌|🔴|💥)/u;
const WARN_EMOJI = /^\s*(⚠️|⚠|🔐|💰|🚫|⏳|🌐|🟡)/u;

function emit(level: Level, scope: string, args: unknown[]) {
  if (ORDER[level] < ORDER[threshold] && level !== 'error' && level !== 'warn') {
    logCounts[level]++;
    return;
  }
  logCounts[level]++;
  const now = new Date();
  const text = formatArgs(args).replace(EMOJI_PREFIX, '');
  const tag = c.magenta(scope.padEnd(SCOPE_WIDTH).slice(0, SCOPE_WIDTH));
  const prefix = `${c.gray(timeOf(now))}  ${BADGE[level]}  ${tag} `;
  const indent = ' '.repeat(8 + 2 + 5 + 2 + SCOPE_WIDTH + 1);
  const body = text.split('\n').join('\n' + indent);
  const line = `${prefix}${level === 'error' ? c.red(body) : body}\n`;
  (level === 'warn' || level === 'error' ? process.stderr : process.stdout).write(line);

  if (level === 'warn' || level === 'error') {
    recentProblems.push({ time: now, level, scope, text: text.split('\n')[0].slice(0, 300) });
    if (recentProblems.length > RECENT_MAX) recentProblems.shift();
  }
}

export interface Logger {
  debug: (...args: unknown[]) => void;
  info: (...args: unknown[]) => void;
  warn: (...args: unknown[]) => void;
  error: (...args: unknown[]) => void;
}

export function createLogger(scope: string): Logger {
  return {
    debug: (...a) => emit('debug', scope, a),
    info: (...a) => emit('info', scope, a),
    warn: (...a) => emit('warn', scope, a),
    error: (...a) => emit('error', scope, a),
  };
}

/** Write raw text (banners, tables) without a log prefix. */
export function print(text = '') {
  process.stdout.write(text + '\n');
}

// ─── console.* bridge ───────────────────────────────────────────────────────

/** Source file → short scope name shown in the log */
const SCOPE_BY_FILE: Record<string, string> = {
  AIService: 'ai',
  OcrService: 'ocr',
  CourseController: 'courses',
  ModuleTestController: 'tests',
  ResultsController: 'results',
  IngestController: 'ingest',
  TestController: 'legacy',
  moduleSplitter: 'split',
  supabase: 'db',
  routes: 'api',
  index: 'server',
  config: 'config',
};

function callerScope(): string {
  const stack = new Error().stack?.split('\n') ?? [];
  for (const frame of stack.slice(3)) {
    if (frame.includes('logger.') || frame.includes('node:') || frame.includes('node_modules')) continue;
    const m = frame.match(/[\\/]([A-Za-z0-9_.-]+?)\.(?:ts|mts|js|mjs)[:)]/);
    if (m) return SCOPE_BY_FILE[m[1]] ?? m[1].toLowerCase();
  }
  return 'app';
}

let bridged = false;
export function installConsoleBridge() {
  if (bridged) return;
  bridged = true;
  const levelFor = (args: unknown[], fallback: Level): Level => {
    const first = typeof args[0] === 'string' ? args[0] : '';
    if (fallback === 'info' && ERROR_EMOJI.test(first)) return 'error';
    if (fallback === 'info' && WARN_EMOJI.test(first)) return 'warn';
    return fallback;
  };
  console.log = (...a: unknown[]) => emit(levelFor(a, 'info'), callerScope(), a);
  console.info = (...a: unknown[]) => emit(levelFor(a, 'info'), callerScope(), a);
  console.debug = (...a: unknown[]) => emit('debug', callerScope(), a);
  console.warn = (...a: unknown[]) => emit('warn', callerScope(), a);
  console.error = (...a: unknown[]) => emit('error', callerScope(), a);
}
