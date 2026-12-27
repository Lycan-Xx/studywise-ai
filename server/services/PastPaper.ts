/**
 * Past question papers.
 *
 * A paper is not study material, so a 'past_paper' upload is handled in two
 * parts:
 *   1. extractExamPattern() reads its structure (sections, counts, types,
 *      topics) and saves each past question as a template on the course.
 *   2. generateStudyNotes() writes one study module per topic, labelled as
 *      AI-written, using the paper's question style for its exam focus.
 *   3. Test generation imitates the saved question templates closely with
 *      fresh numbers/details, like a teacher repeating a question pattern.
 *
 * Needs migration 20261218120000_past_paper.sql (source kind + exam_pattern).
 */
import { supabase } from '../lib/supabase.js';
import { aiService, type ExamPattern } from './AIService.js';
import type { CourseProgress } from './CourseProgress.js';
import { mergeTopicLists } from './examWeights.js';
import { patternTemplates } from './examPatternPrompt.js';

export type SourceKind = 'notes' | 'past_paper';

/** Read the requested kind from a request body (defaults to notes). */
export function sourceKindFrom(body: any): SourceKind {
  const raw = body?.source_kind ?? body?.kind;
  return raw === 'past_paper' ? 'past_paper' : 'notes';
}

const MAX_TOPICS = 8;

/** Topic names to write modules for, most useful fallbacks included. */
export function pickTopics(pattern: ExamPattern, fallbackTitle: string): string[] {
  const fromTopics = (pattern.topics ?? [])
    .map((t) => t?.name?.trim())
    .filter((n): n is string => !!n && n.length >= 2);
  const source = fromTopics.length
    ? fromTopics
    : (pattern.sections ?? []).map((s) => s.name?.trim()).filter(Boolean);

  const unique: string[] = [];
  const seen = new Set<string>();
  for (const name of source) {
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(name.slice(0, 120));
    if (unique.length >= MAX_TOPICS) break;
  }
  if (unique.length) return unique;
  const fallback = fallbackTitle.replace(/\.[^/.]+$/, '').trim().slice(0, 80);
  return [fallback || 'Past paper topics'];
}

export interface PastPaperModule {
  course_id: string;
  title: string;
  content: string;
  module_order: number;
  word_count: number;
  estimated_read_time: number;
}

/**
 * Extract the paper's pattern and write one study module per topic.
 * Throws if the pattern can't be read or no notes could be written.
 */
export async function buildPastPaperModules(opts: {
  courseId: string;
  content: string;
  filename: string;
  context?: string | null;
  onProgress?: (progress: CourseProgress) => void;
}): Promise<{ pattern: ExamPattern; modules: PastPaperModule[] }> {
  const context = opts.context?.trim() || undefined;
  opts.onProgress?.({ kind: 'paper' });
  const pattern = await aiService.extractExamPattern(opts.content, opts.filename);
  const topics = pickTopics(pattern, opts.filename);

  // One call per topic; a failed topic is skipped rather than losing the course
  let done = 0;
  opts.onProgress?.({ kind: 'notes', topics: topics.length, done });
  const results = await Promise.allSettled(
    topics.map(async (topic) => {
      try {
        return await aiService.generateStudyNotes({
          topic,
          pattern,
          context,
          subject: opts.filename,
        });
      } finally {
        done += 1;
        opts.onProgress?.({ kind: 'notes', topics: topics.length, done });
      }
    })
  );

  const modules: PastPaperModule[] = [];
  results.forEach((result, i) => {
    if (result.status !== 'fulfilled') {
      console.warn(`Past-paper notes failed for topic "${topics[i]}":`, result.reason);
      return;
    }
    const notes = result.value?.trim();
    if (!notes) return;
    const words = notes.split(/\s+/).filter(Boolean).length;
    modules.push({
      course_id: opts.courseId,
      title: topics[i],
      content: notes,
      module_order: modules.length + 1,
      word_count: words,
      estimated_read_time: Math.max(1, Math.ceil(words / 200)),
    });
  });

  if (modules.length === 0) {
    throw new Error('Could not write study notes from this past paper');
  }
  return { pattern, modules };
}

/** Read only the paper's structure: no notes are written (a course with handouts) */
export async function readPaperPattern(
  content: string,
  filename: string,
  onProgress?: (progress: CourseProgress) => void
): Promise<ExamPattern> {
  onProgress?.({ kind: 'paper' });
  const pattern = await aiService.extractExamPattern(content, filename);
  return { ...pattern, generatedNotes: false };
}

/** Merge a newly read pattern into the course's existing one. */
export function mergePatterns(existing: ExamPattern | null | undefined, next: ExamPattern): ExamPattern {
  if (!existing) return next;

  // Each paper gets one equal vote, so amounts from one paper's raw marks can
  // not outweigh another paper's shares
  const papers = existing.topicSources && existing.topicSources > 0 ? existing.topicSources : 1;
  const topics = mergeTopicLists(existing.topics ?? [], next.topics ?? [], papers) as ExamPattern['topics'];

  const templates = [...patternTemplates(existing)];
  const seenQuestions = new Set(templates.map((t) => t.question.toLowerCase()));
  for (const t of patternTemplates(next)) {
    const key = t.question.toLowerCase();
    if (!t.question || seenQuestions.has(key)) continue;
    seenQuestions.add(key);
    templates.push(t);
  }
  const questionTemplates = templates.slice(0, 200);

  return {
    ...next,
    topics,
    questionTemplates,
    originalQuestions: questionTemplates.map((t) => t.question),
    topicSources: papers + 1,
    // Notes stay AI-written if any earlier paper wrote them
    generatedNotes: !!existing.generatedNotes || !!next.generatedNotes,
  };
}

/** Save the course's exam pattern (newest sections win). */
export async function saveExamPattern(
  courseId: string,
  pattern: ExamPattern,
  opts: { resetStudyViews?: boolean } = {}
): Promise<void> {
  const { error } = await supabase.from('courses').update({ exam_pattern: pattern }).eq('id', courseId);
  if (error) {
    console.warn(
      'Could not save the exam pattern — has migration 20261218120000_past_paper.sql been applied?',
      error.message
    );
    return;
  }
  // Only a changed pattern affects the simplified explanations. A mapping
  // update is pattern metadata and must not throw away every saved module.
  if (opts.resetStudyViews === false) return;
  // Simplified explanations use the paper's question pattern for their exam
  // focus: clear saved ones so they pick up the new/merged pattern next open.
  const { error: resetError } = await supabase
    .from('modules')
    .update({ study_content: null })
    .eq('course_id', courseId);
  if (resetError && !['42703', 'PGRST204'].includes(resetError.code)) {
    console.warn('Could not clear cached simplified explanations:', resetError.message);
  }
}

/** Mark the course's first source as a past paper (after ensureSources). */
export async function markFirstSourceKind(courseId: string, kind: SourceKind): Promise<void> {
  const { data: first, error } = await supabase
    .from('course_sources')
    .select('id')
    .eq('course_id', courseId)
    .order('position', { ascending: true })
    .limit(1)
    .maybeSingle();
  if (error || !first) return;
  const { error: updateError } = await supabase.from('course_sources').update({ kind }).eq('id', first.id);
  if (updateError) {
    console.warn('Could not record the source kind — is migration 20261218120000 applied?', updateError.message);
  }
}
