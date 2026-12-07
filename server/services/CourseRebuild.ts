/**
 * Rebuilding a course's modules from its source text, with the student's
 * current instructions and chosen module length.
 *
 * Safe by construction:
 *  - The new modules are worked out first; the course is only touched once
 *    they exist. The swap itself is one database transaction
 *    (replace_course_modules, migration 20261209090000), so a failure at any
 *    point leaves the course exactly as it was.
 *  - Test results move to the new module that holds most of their old
 *    module's text. A result with no clear match keeps its course and only
 *    loses its module link; nothing is deleted.
 *
 * Splitting is done in code (moduleSplitter), so a rebuild is quick: one AI
 * call for titles. Formatting the new modules runs in the background
 * afterwards, as for a new course; until a module is formatted again, an
 * unchanged module keeps showing its old formatted text.
 */
import { randomUUID } from 'node:crypto';
import { supabase } from '../lib/supabase.js';
import { createLogger } from '../lib/logger.js';
import { aiService } from './AIService.js';
import { formatCourse } from './formatting/ModuleFormatter.js';
import type { ModuleLength } from './moduleSplitter.js';

const log = createLogger('rebuild');

/** Rebuilds allowed per course, and per student across courses, in 24 hours */
export const REBUILD_LIMITS = { perCourse: 3, perUser: 10 } as const;
/** A rebuild still 'running' after this long was cut off (server restart) */
const STALE_MS = 15 * 60_000;

const DAY_MS = 24 * 60 * 60_000;

export class RebuildError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

const isMissing = (error: any) =>
  !!error && (['42P01', '42703', '42883', 'PGRST202', 'PGRST204', 'PGRST205'].includes(error.code) || /does not exist|could not find/i.test(error.message ?? ''));

export const MIGRATION_NEEDED = new RebuildError(
  'Rebuilding needs database migration 20261209090000_course_settings.sql.',
  503
);

// ─── Matching old modules to new ones ────────────────────────────────────────

const SHINGLE = 5;

function shingles(text: string): Set<string> {
  const words = text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  const out = new Set<string>();
  if (words.length < SHINGLE) {
    if (words.length) out.add(words.join(' '));
    return out;
  }
  for (let i = 0; i + SHINGLE <= words.length; i++) out.add(words.slice(i, i + SHINGLE).join(' '));
  return out;
}

/**
 * For each old module, the new module holding most of its text, if that is at
 * least `minShare` of it. Text is compared as runs of 5 words, so changed
 * boundaries, merged or split modules and tidied whitespace all still match.
 */
export function matchModules(
  oldModules: Array<{ id: string; content: string }>,
  newModules: Array<{ id: string; content: string }>,
  minShare = 0.5
): Map<string, string> {
  const newSets = newModules.map((m) => shingles(m.content));
  const moves = new Map<string, string>();
  for (const old of oldModules) {
    const own = shingles(old.content);
    if (!own.size) continue;
    let best = -1;
    let bestShare = 0;
    newSets.forEach((set, i) => {
      let shared = 0;
      for (const s of own) if (set.has(s)) shared++;
      const share = shared / own.size;
      if (share > bestShare) {
        bestShare = share;
        best = i;
      }
    });
    if (best >= 0 && bestShare >= minShare) moves.set(old.id, newModules[best].id);
  }
  return moves;
}

// ─── Limits ──────────────────────────────────────────────────────────────────

export interface RebuildStatus {
  limit: number;
  leftToday: number;
  /** When the next rebuild becomes available, if none are left */
  nextAt: string | null;
  running: boolean;
  last: {
    status: 'running' | 'done' | 'failed';
    module_length: ModuleLength;
    modules_before: number | null;
    modules_after: number | null;
    results_moved: number | null;
    results_unlinked: number | null;
    error: string | null;
    started_at: string;
    finished_at: string | null;
  } | null;
}

/** Marks rebuilds cut off by a server restart as failed, so they don't block the course */
async function clearStale(courseId: string) {
  await supabase
    .from('course_rebuilds')
    .update({ status: 'failed', error: 'Interrupted', finished_at: new Date().toISOString() })
    .eq('course_id', courseId)
    .eq('status', 'running')
    .lt('started_at', new Date(Date.now() - STALE_MS).toISOString());
}

export async function rebuildStatus(courseId: string, userId: string): Promise<RebuildStatus> {
  await clearStale(courseId);
  const since = new Date(Date.now() - DAY_MS).toISOString();
  // Failed rebuilds don't count against the limit: they changed nothing
  const [course, user, last] = await Promise.all([
    supabase
      .from('course_rebuilds')
      .select('started_at')
      .eq('course_id', courseId)
      .neq('status', 'failed')
      .gte('started_at', since)
      .order('started_at', { ascending: true }),
    supabase
      .from('course_rebuilds')
      .select('started_at')
      .eq('user_id', userId)
      .neq('status', 'failed')
      .gte('started_at', since)
      .order('started_at', { ascending: true }),
    supabase
      .from('course_rebuilds')
      .select('status, module_length, modules_before, modules_after, results_moved, results_unlinked, error, started_at, finished_at')
      .eq('course_id', courseId)
      .order('started_at', { ascending: false })
      .limit(1)
      .maybeSingle(),
  ]);
  for (const r of [course, user, last]) {
    if (isMissing(r.error)) throw MIGRATION_NEEDED;
    if (r.error) throw r.error;
  }
  const usedCourse = course.data ?? [];
  const usedUser = user.data ?? [];
  const leftToday = Math.max(0, Math.min(REBUILD_LIMITS.perCourse - usedCourse.length, REBUILD_LIMITS.perUser - usedUser.length));

  // The oldest rebuild in the window that is holding the limit
  let nextAt: string | null = null;
  if (leftToday === 0) {
    const holding =
      usedCourse.length >= REBUILD_LIMITS.perCourse
        ? usedCourse[usedCourse.length - REBUILD_LIMITS.perCourse]
        : usedUser[usedUser.length - REBUILD_LIMITS.perUser];
    if (holding) nextAt = new Date(new Date(holding.started_at).getTime() + DAY_MS).toISOString();
  }

  return {
    limit: REBUILD_LIMITS.perCourse,
    leftToday,
    nextAt,
    running: last.data?.status === 'running',
    last: (last.data as RebuildStatus['last']) ?? null,
  };
}

// ─── Rebuild ─────────────────────────────────────────────────────────────────

export interface RebuildOutcome {
  modulesBefore: number;
  modulesAfter: number;
  resultsMoved: number;
  resultsUnlinked: number;
  /** Old module id → the new module holding its text (keeps the student's place) */
  moves: Record<string, string>;
}

export async function rebuildCourse(courseId: string, userId: string, moduleLength: ModuleLength): Promise<RebuildOutcome> {
  const { data: course, error: courseError } = await supabase
    .from('courses')
    .select('id, source_content, user_context, detected_headings, heading_detection_method')
    .eq('id', courseId)
    .eq('user_id', userId)
    .maybeSingle();
  if (courseError) throw courseError;
  if (!course) throw new RebuildError('Course not found', 404);
  if (!course.source_content?.trim()) throw new RebuildError('This course has no saved text to rebuild from.', 422);

  const status = await rebuildStatus(courseId, userId);
  if (status.running) throw new RebuildError('This course is already being rebuilt.', 409);
  if (status.leftToday <= 0) throw new RebuildError('No rebuilds left for today. Try again tomorrow.', 429);

  const { data: job, error: jobError } = await supabase
    .from('course_rebuilds')
    .insert({ course_id: courseId, user_id: userId, module_length: moduleLength })
    .select('id')
    .single();
  if (jobError) {
    // The unique index: another rebuild started a moment ago
    if (jobError.code === '23505') throw new RebuildError('This course is already being rebuilt.', 409);
    if (isMissing(jobError)) throw MIGRATION_NEEDED;
    throw jobError;
  }

  const finish = (fields: Record<string, unknown>) =>
    supabase.from('course_rebuilds').update({ ...fields, finished_at: new Date().toISOString() }).eq('id', job.id);

  try {
    const instructions: string | null = course.user_context?.trim() || null;
    const parts = await aiService.parseContentIntoModules({
      content: course.source_content,
      context: instructions ?? undefined,
      courseId,
      detectedHeadings: course.detected_headings || [],
      headingDetectionMethod: course.heading_detection_method || 'none',
      moduleLength,
    });

    const { data: oldModules, error: oldError } = await supabase
      .from('modules')
      .select('id, content, formatted_content')
      .eq('course_id', courseId);
    if (oldError) throw oldError;
    const old = oldModules ?? [];

    const fresh = parts.map((p) => {
      // An unchanged module shows its old formatted text until it is formatted again
      const same = old.find((o) => o.content === p.content);
      return {
        id: randomUUID(),
        title: p.title,
        content: p.content,
        module_order: p.module_order,
        word_count: p.word_count,
        estimated_read_time: p.estimated_read_time,
        formatted_content: same?.formatted_content ?? null,
      };
    });
    const moves = matchModules(
      old.map((o) => ({ id: o.id, content: o.content ?? '' })),
      fresh
    );

    const { data: outcome, error: swapError } = await supabase.rpc('replace_course_modules', {
      p_course_id: courseId,
      p_modules: fresh,
      p_moves: Object.fromEntries(moves),
      p_module_length: moduleLength,
      p_built_context: instructions,
    });
    if (swapError) throw isMissing(swapError) ? MIGRATION_NEEDED : swapError;

    const result: RebuildOutcome = {
      modulesBefore: old.length,
      modulesAfter: fresh.length,
      resultsMoved: Number((outcome as any)?.results_moved) || 0,
      resultsUnlinked: Number((outcome as any)?.results_unlinked) || 0,
      moves: Object.fromEntries(moves),
    };
    await finish({
      status: 'done',
      modules_before: result.modulesBefore,
      modules_after: result.modulesAfter,
      results_moved: result.resultsMoved,
      results_unlinked: result.resultsUnlinked,
    });
    log.info(
      `Rebuilt course ${courseId.slice(0, 8)}: ${result.modulesBefore} → ${result.modulesAfter} modules (${moduleLength}), ` +
        `${result.resultsMoved} result(s) moved, ${result.resultsUnlinked} unlinked`
    );

    void formatCourse(courseId, userId).catch((err) => log.error('Formatting after rebuild failed:', err));
    return result;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await finish({ status: 'failed', error: message.slice(0, 500) });
    throw err;
  }
}
