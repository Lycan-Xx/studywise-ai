/**
 * A course's sources: the text of each upload it was built from
 * (docs/course-settings-plan.md, step 2; migration 20261210090000).
 *
 *  - Adding material splits the new text into modules (as for a new course)
 *    and appends them. Existing modules and test scores are untouched.
 *  - Removing a source deletes its modules and their module tests, with
 *    their results (the student confirms, with the count). Final exams stay.
 *  - A rebuild splits every source on its own, in order (CourseRebuild).
 *
 * Both changes run as one database transaction (add_course_source,
 * remove_course_source) and take the same lock on the course as a rebuild.
 */
import { randomUUID } from 'node:crypto';
import { supabase } from '../lib/supabase.js';
import { createLogger } from '../lib/logger.js';
import { aiService } from './AIService.js';
import { formatCourse } from './formatting/ModuleFormatter.js';
import { isModuleLength, type ModuleLength } from './moduleSplitter.js';
import { RebuildError, rebuildStatus } from './CourseRebuild.js';
import { refreshWeights } from './topicWeights.js';
import { buildPastPaperModules, mergePatterns, readPaperPattern, saveExamPattern } from './PastPaper.js';
import type { ExamPattern } from './AIService.js';
import type { CourseProgress } from './CourseProgress.js';

const log = createLogger('sources');

/** Sources one course can have */
export const MAX_SOURCES = 10;
/** Text one course can hold across its sources (the largest course today is ~120k) */
export const MAX_COURSE_CHARACTERS = 2_000_000;

const FILE_TYPES = ['pdf', 'docx', 'txt', 'md', 'image'] as const;
const HEADING_METHODS = ['html', 'markdown', 'heuristic', 'none'] as const;

export const SOURCES_MIGRATION_NEEDED = new RebuildError(
  'Adding material needs database migration 20261210090000_course_sources.sql.',
  503
);

const isMissing = (error: any) =>
  !!error && (['42P01', '42703', '42883', 'PGRST202', 'PGRST204', 'PGRST205'].includes(error.code) || /does not exist|could not find/i.test(error.message ?? ''));

export interface SourceSummary {
  id: string;
  filename: string;
  file_type: string;
  position: number;
  added_at: string;
  characters: number;
  words: number;
  kind?: 'notes' | 'past_paper';
  /** Modules built from this source */
  modules: number;
  /** Module test results that removing it would delete */
  results: number;
}

/** The course's sources in order, or null when the migration isn't applied */
export async function listSources(courseId: string): Promise<SourceSummary[] | null> {
  const { data, error } = await supabase.rpc('course_sources_summary', { p_course_id: courseId });
  if (isMissing(error)) return null;
  if (error) throw error;
  return ((data as any[]) ?? []).map((s) => ({ ...s, characters: Number(s.characters), words: Number(s.words), modules: Number(s.modules), results: Number(s.results) }));
}

/**
 * Courses created before this server version (or between the migration and
 * a deploy) have their text only on the course: give them their first source
 * and point unassigned modules at it. Safe to call any number of times.
 */
export async function ensureSources(courseId: string): Promise<void> {
  const { count, error } = await supabase
    .from('course_sources')
    .select('id', { count: 'exact', head: true })
    .eq('course_id', courseId);
  if (isMissing(error)) throw SOURCES_MIGRATION_NEEDED;
  if (error) throw error;

  let firstId: string | null = null;
  if (!count) {
    const { data: course, error: courseError } = await supabase
      .from('courses')
      .select('source_filename, source_file_type, source_content, detected_headings, heading_detection_method, created_at')
      .eq('id', courseId)
      .single();
    if (courseError) throw courseError;
    if (!course.source_content?.trim()) return;
    const { data: created, error: insertError } = await supabase
      .from('course_sources')
      .insert({
        course_id: courseId,
        filename: course.source_filename?.trim() || 'Uploaded text',
        file_type: course.source_file_type?.trim() || 'txt',
        content: course.source_content,
        detected_headings: course.detected_headings ?? [],
        heading_detection_method: course.heading_detection_method || 'none',
        position: 1,
        created_at: course.created_at,
      })
      .select('id')
      .single();
    if (insertError) throw insertError;
    firstId = created.id;
  } else {
    const { data: first } = await supabase
      .from('course_sources')
      .select('id')
      .eq('course_id', courseId)
      .order('position')
      .limit(1)
      .single();
    firstId = first?.id ?? null;
  }
  if (firstId) {
    const { error: linkError } = await supabase.from('modules').update({ source_id: firstId }).eq('course_id', courseId).is('source_id', null);
    if (linkError) throw linkError;
  }
}

export interface NewSource {
  filename: string;
  file_type: string;
  content: string;
  detected_headings: unknown[];
  heading_detection_method: string;
  kind: 'notes' | 'past_paper';
}

/** Checks an upload's fields; returns the problem in words, or the cleaned source */
export function readNewSource(body: any): NewSource | string {
  const filename = typeof body?.filename === 'string' ? body.filename.trim().slice(0, 255) : '';
  const content = typeof body?.content === 'string' ? body.content : '';
  if (!filename) return 'The file needs a name.';
  if (!content.trim()) return 'No text could be found in this file.';
  const fileType = FILE_TYPES.includes(body?.file_type) ? body.file_type : 'txt';
  const method = HEADING_METHODS.includes(body?.heading_detection_method) ? body.heading_detection_method : 'none';
  const headings = Array.isArray(body?.detected_headings) ? body.detected_headings.slice(0, 2000) : [];
  const kind: NewSource['kind'] =
    (body?.source_kind ?? body?.kind) === 'past_paper' ? 'past_paper' : 'notes';
  return { filename, file_type: fileType, content, detected_headings: headings, heading_detection_method: method, kind };
}

export interface AddOutcome {
  sourceId: string;
  modulesAdded: number;
  totalModules: number;
}

export async function addSource(
  courseId: string,
  userId: string,
  source: NewSource,
  onProgress?: (progress: CourseProgress) => void
): Promise<AddOutcome> {
  const { data: course, error: courseError } = await supabase
    .from('courses')
    .select('id, user_context, module_length, exam_pattern')
    .eq('id', courseId)
    .eq('user_id', userId)
    .maybeSingle();
  if (courseError) throw courseError;
  if (!course) throw new RebuildError('Course not found', 404);

  await ensureSources(courseId);
  const sources = (await listSources(courseId)) ?? [];
  if (sources.length >= MAX_SOURCES) {
    throw new RebuildError(`A course can have up to ${MAX_SOURCES} sources. Remove one first, or start a new course.`, 409);
  }
  const held = sources.reduce((n, s) => n + s.characters, 0);
  if (held + source.content.length > MAX_COURSE_CHARACTERS) {
    throw new RebuildError('This course would be too large with this file. Start a new course for it instead.', 413);
  }
  // A rebuild replaces every module: adding at the same time would be lost
  const status = await rebuildStatus(courseId, userId).catch(() => null);
  if (status?.running) throw new RebuildError('This course is being rebuilt. Try again in a minute.', 409);

  const moduleLength: ModuleLength = isModuleLength(course.module_length) ? course.module_length : 'standard';
  let parts: Array<Awaited<ReturnType<typeof aiService.parseContentIntoModules>>[number]>;
  let pattern: ExamPattern | null = null;

  if (source.kind === 'past_paper' && sources.some((s) => s.kind !== 'past_paper')) {
    // The course has handouts: the paper only sets the exam style and topic weights
    const next = await readPaperPattern(source.content, source.filename, onProgress);
    pattern = mergePatterns(course.exam_pattern as ExamPattern | null, next);
    pattern.generatedNotes = !!(course.exam_pattern as ExamPattern | null)?.generatedNotes;
    parts = [];
  } else if (source.kind === 'past_paper') {
    // A paper alone has nothing to study from: write notes per topic
    const paper = await buildPastPaperModules({
      courseId,
      content: source.content,
      filename: source.filename,
      context: course.user_context,
      onProgress,
    });
    pattern = mergePatterns(course.exam_pattern as ExamPattern | null, paper.pattern);
    parts = paper.modules;
  } else {
    parts = await aiService.parseContentIntoModules({
      content: source.content,
      context: course.user_context?.trim() || undefined,
      courseId,
      detectedHeadings: source.detected_headings as any,
      headingDetectionMethod: source.heading_detection_method as any,
      moduleLength,
      onProgress,
    });
  }

  const { data, error } = await supabase.rpc('add_course_source', {
    p_course_id: courseId,
    p_source: source,
    p_modules: parts.map((p) => ({
      id: randomUUID(),
      title: p.title,
      content: p.content,
      module_order: p.module_order,
      word_count: p.word_count,
      estimated_read_time: p.estimated_read_time,
    })),
    p_max_sources: MAX_SOURCES,
  });
  if (isMissing(error)) throw SOURCES_MIGRATION_NEEDED;
  if (error?.code === 'P0002') throw new RebuildError(`A course can have up to ${MAX_SOURCES} sources.`, 409);
  if (error) throw error;
  if (pattern) await saveExamPattern(courseId, pattern);
  // A paper beside handouts: work out which handouts it stresses, and what they miss
  if (pattern && parts.length === 0) await refreshWeights(courseId).catch(() => {});

  const outcome: AddOutcome = {
    sourceId: (data as any).source_id,
    modulesAdded: Number((data as any).modules_added),
    totalModules: Number((data as any).total_modules),
  };
  log.info(`Course ${courseId.slice(0, 8)}: added "${source.filename}" as ${outcome.modulesAdded} module(s)`);
  // Readable versions of the new modules, in the background
  void formatCourse(courseId, userId).catch((err) => log.error('Formatting after adding a source failed:', err));
  return outcome;
}

export interface RemoveOutcome {
  modulesRemoved: number;
  resultsDeleted: number;
  totalModules: number;
}

/**
 * Remove a source and its modules. `discardScores` is the student's
 * confirmation that the module test results for them may be deleted.
 */
export async function removeSource(courseId: string, userId: string, sourceId: string, discardScores: boolean): Promise<RemoveOutcome> {
  const { data: course, error: courseError } = await supabase
    .from('courses')
    .select('id')
    .eq('id', courseId)
    .eq('user_id', userId)
    .maybeSingle();
  if (courseError) throw courseError;
  if (!course) throw new RebuildError('Course not found', 404);

  await ensureSources(courseId);
  const sources = (await listSources(courseId)) ?? [];
  const source = sources.find((s) => s.id === sourceId);
  if (!source) throw new RebuildError('That source is not part of this course.', 404);
  if (sources.length <= 1) throw new RebuildError("A course needs at least one source. Delete the course instead.", 409);
  // A past paper next to handouts has no modules of its own
  if (sources.filter((s) => s.id !== sourceId).every((s) => s.kind === 'past_paper' && s.modules === 0)) {
    throw new RebuildError('Without this source the course would have nothing to study from. Add other material first, or delete the course.', 409);
  }
  if (!discardScores && source.results > 0) {
    throw new RebuildError("Removing this source deletes its modules' test results. Confirm to continue.", 409);
  }
  const status = await rebuildStatus(courseId, userId).catch(() => null);
  if (status?.running) throw new RebuildError('This course is being rebuilt. Try again in a minute.', 409);

  const { data, error } = await supabase.rpc('remove_course_source', { p_course_id: courseId, p_source_id: sourceId });
  if (isMissing(error)) throw SOURCES_MIGRATION_NEEDED;
  if (error?.code === 'P0002') throw new RebuildError('That source is not part of this course.', 404);
  if (error?.code === 'P0003') throw new RebuildError('A course needs at least one source.', 409);
  if (error) throw error;

  const outcome: RemoveOutcome = {
    modulesRemoved: Number((data as any).modules_removed),
    resultsDeleted: Number((data as any).results_deleted),
    totalModules: Number((data as any).total_modules),
  };
  log.info(`Course ${courseId.slice(0, 8)}: removed "${source.filename}" (${outcome.modulesRemoved} module(s), ${outcome.resultsDeleted} result(s))`);
  return outcome;
}

/** Each source's text, in order, for a rebuild */
export async function sourcesForRebuild(courseId: string) {
  await ensureSources(courseId);
  const { data, error } = await supabase
    .from('course_sources')
    .select('id, filename, content, detected_headings, heading_detection_method, kind')
    .eq('course_id', courseId)
    .order('position');
  if (error) throw error;
  return data ?? [];
}
