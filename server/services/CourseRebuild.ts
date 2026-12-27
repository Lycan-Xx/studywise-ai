/**
 * Rebuilding a course's modules from its source texts, with the student's
 * current instructions and chosen module length.
 *
 * Safe by construction:
 *  - The new modules are worked out first; the course is only touched once
 *    they exist. The swap itself is one database transaction
 *    (replace_course_modules, migration 20261209090000), so a failure at any
 *    point leaves the course exactly as it was.
 *  - A rebuild starts the course fresh: its tests and their results (module
 *    tests and final exams) are deleted in the same transaction. The app
 *    warns the student, with the number of results, and the API refuses to
 *    delete results unless the request confirms it (discard_scores).
 *
 * Splitting is done in code (moduleSplitter), so a rebuild is quick: one AI
 * call for titles. Formatting the new modules runs in the background
 * afterwards, as for a new course; until a module is formatted again, an
 * unchanged module keeps showing its old formatted text.
 */
import { randomUUID } from 'node:crypto';
import { supabase } from '../lib/supabase.js';
import { createLogger } from '../lib/logger.js';
import { aiService, type ExamPattern } from './AIService.js';
import { formatCourse } from './formatting/ModuleFormatter.js';
import type { ModuleLength } from './moduleSplitter.js';
import { refreshWeights } from './topicWeights.js';
import { buildPastPaperModules, mergePatterns, readPaperPattern, saveExamPattern } from './PastPaper.js';
import type { CourseProgress } from './CourseProgress.js';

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
  'Rebuilding needs database migrations 20261209090000_course_settings.sql and 20261209100000_rebuild_resets_scores.sql.',
  503
);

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
    results_deleted: number | null;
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
      .select('status, module_length, modules_before, modules_after, results_deleted, error, started_at, finished_at')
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

/**
 * The text to rebuild from: the course's sources (migration 20261210090000),
 * or, before that migration, the one text saved on the course.
 */
async function rebuildSources(course: {
  id: string;
  source_filename?: string | null;
  source_content: string;
  detected_headings: any;
  heading_detection_method: string | null;
}) {
  // Loaded here, not at the top: CourseSources imports this module
  const { sourcesForRebuild, SOURCES_MIGRATION_NEEDED } = await import('./CourseSources.js');
  try {
    const sources = await sourcesForRebuild(course.id);
    if (sources.length) return sources;
  } catch (err) {
    if (err !== SOURCES_MIGRATION_NEEDED) throw err;
  }
  return [{
    id: null,
    filename: course.source_filename ?? null,
    content: course.source_content,
    detected_headings: course.detected_headings,
    heading_detection_method: course.heading_detection_method,
  }];
}

// ─── Rebuild ─────────────────────────────────────────────────────────────────

export interface RebuildOutcome {
  modulesBefore: number;
  modulesAfter: number;
  /** Test results deleted with the old modules */
  resultsDeleted: number;
}

/** Test results a rebuild of this course would delete (module tests and final exams) */
export async function courseResultCount(courseId: string): Promise<number> {
  const { data: modules } = await supabase.from('modules').select('id').eq('course_id', courseId);
  const ids = (modules ?? []).map((m) => m.id);
  const { data: tests, error } = await supabase
    .from('tests')
    .select('id')
    .or(ids.length ? `course_id.eq.${courseId},module_id.in.(${ids.join(',')})` : `course_id.eq.${courseId}`);
  if (error) throw error;
  if (!tests?.length) return 0;
  const { count, error: countError } = await supabase
    .from('test_results')
    .select('id', { count: 'exact', head: true })
    .in('test_id', tests.map((t) => t.id));
  if (countError) throw countError;
  return count ?? 0;
}

/**
 * Rebuild a course. `discardScores` is the student's confirmation that the
 * course's test results may be deleted; without it a course with results is
 * left alone.
 */
export async function rebuildCourse(
  courseId: string,
  userId: string,
  moduleLength: ModuleLength,
  discardScores: boolean,
  onProgress?: (progress: CourseProgress) => void
): Promise<RebuildOutcome> {
  const { data: course, error: courseError } = await supabase
    .from('courses')
    .select('id, title, source_filename, source_content, user_context, detected_headings, heading_detection_method')
    .eq('id', courseId)
    .eq('user_id', userId)
    .maybeSingle();
  if (courseError) throw courseError;
  if (!course) throw new RebuildError('Course not found', 404);
  if (!course.source_content?.trim()) throw new RebuildError('This course has no saved text to rebuild from.', 422);

  const status = await rebuildStatus(courseId, userId);
  if (status.running) throw new RebuildError('This course is already being rebuilt.', 409);
  if (status.leftToday <= 0) throw new RebuildError('No rebuilds left for today. Try again tomorrow.', 429);
  if (!discardScores && (await courseResultCount(courseId)) > 0) {
    throw new RebuildError("Rebuilding deletes this course's test results. Confirm to continue.", 409);
  }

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
    // Each source is split on its own, in order; their modules follow one another
    const sources = await rebuildSources(course);
    const parts: Array<Awaited<ReturnType<typeof aiService.parseContentIntoModules>>[number] & { source_id: string | null }> = [];
    let rebuildPattern: ExamPattern | null = null;
    for (let index = 0; index < sources.length; index++) {
      const source = sources[index];
      const sourceKind = (source as any).kind === 'past_paper' ? 'past_paper' : 'notes';
      const filename = (source as any).filename || course.title || `Source ${index + 1}`;
      onProgress?.({ kind: 'source', index, total: sources.length, filename, sourceKind });
      let split: Array<{
        course_id: string;
        title: string;
        content: string;
        module_order: number;
        word_count: number;
        estimated_read_time: number;
      }>;
      if (sourceKind === 'past_paper' && sources.some((s: any) => s.kind !== 'past_paper')) {
        // With handouts in the course, a paper only sets the exam style and topic weights
        const next = await readPaperPattern(source.content, filename, onProgress);
        rebuildPattern = mergePatterns(rebuildPattern, next);
        rebuildPattern.generatedNotes = false;
        split = [];
      } else if (sourceKind === 'past_paper') {
        // A paper alone is rebuilt the way it was first built: structure
        // read again, study notes written per topic.
        const paper = await buildPastPaperModules({
          courseId,
          content: source.content,
          filename,
          context: instructions,
          onProgress,
        });
        split = paper.modules;
        rebuildPattern = mergePatterns(rebuildPattern, paper.pattern);
      } else {
        split = await aiService.parseContentIntoModules({
          content: source.content,
          context: instructions ?? undefined,
          courseId,
          detectedHeadings: source.detected_headings || [],
          headingDetectionMethod: source.heading_detection_method || 'none',
          moduleLength,
          onProgress,
        });
      }
      onProgress?.({ kind: 'sourceDone', index, modules: split.length });
      for (const p of split) parts.push({ ...p, module_order: parts.length + 1, source_id: source.id });
    }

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
        source_id: p.source_id,
        title: p.title,
        content: p.content,
        module_order: p.module_order,
        word_count: p.word_count,
        estimated_read_time: p.estimated_read_time,
        formatted_content: same?.formatted_content ?? null,
      };
    });

    onProgress?.({ kind: 'saving' });
    const { data: outcome, error: swapError } = await supabase.rpc('replace_course_modules', {
      p_course_id: courseId,
      p_modules: fresh,
      p_module_length: moduleLength,
      p_built_context: instructions,
    });
    if (swapError) throw isMissing(swapError) ? MIGRATION_NEEDED : swapError;
    if (rebuildPattern) {
      await saveExamPattern(courseId, rebuildPattern);
      if (!rebuildPattern.generatedNotes) await refreshWeights(courseId).catch(() => {});
    }

    const result: RebuildOutcome = {
      modulesBefore: old.length,
      modulesAfter: fresh.length,
      resultsDeleted: Number((outcome as any)?.results_deleted) || 0,
    };
    await finish({
      status: 'done',
      modules_before: result.modulesBefore,
      modules_after: result.modulesAfter,
      results_deleted: result.resultsDeleted,
    });
    log.info(
      `Rebuilt course ${courseId.slice(0, 8)}: ${result.modulesBefore} → ${result.modulesAfter} modules (${moduleLength}), ` +
        `${result.resultsDeleted} test result(s) deleted`
    );

    void formatCourse(courseId, userId).catch((err) => log.error('Formatting after rebuild failed:', err));
    return result;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await finish({ status: 'failed', error: message.slice(0, 500) });
    throw err;
  }
}
