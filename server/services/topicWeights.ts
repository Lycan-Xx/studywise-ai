/**
 * Maps a past paper's topics onto the course's modules, so an exam gives more
 * questions to the modules the paper stresses. The mapping is one AI call,
 * saved on the exam pattern and redone when the modules change.
 */
import { createHash } from 'node:crypto';
import { aiService, type ExamPattern } from './AIService.js';
import { saveExamPattern } from './PastPaper.js';
import { normaliseTopicWeights } from './examWeights.js';

export interface TopicMapping {
  /** Which modules this mapping was made for */
  signature: string;
  /** moduleId → share of the exam (not normalised) */
  byModule: Record<string, number>;
  /** Paper topics no module covers */
  uncovered: string[];
}

type Mod = { id: string; title: string; content: string };

/** Bump when matching/weighting changes, so saved mappings are redone */
const WEIGHTS_VERSION = 2;

export const signatureOf = (modules: Array<{ id: string }>) =>
  createHash('sha1')
    .update(`${WEIGHTS_VERSION}:${modules.map((m) => m.id).join(',')}`)
    .digest('hex')
    .slice(0, 16);

/** Every module keeps at least this share of the average weight, so none vanish from the exam */
const FLOOR = 0.1;

/** matches[i] = the 0-based modules covering topic i (empty: none) */
export function weighModules(
  topics: Array<{ name: string; weight?: number }>,
  matches: number[][],
  moduleCount: number
): { weights: number[]; uncovered: string[] } {
  const weights = new Array<number>(moduleCount).fill(0);
  const uncovered: string[] = [];
  const normalised = normaliseTopicWeights(topics);
  normalised.forEach((t, i) => {
    const hit = (matches[i] ?? []).filter((n) => Number.isInteger(n) && n >= 0 && n < moduleCount);
    if (!hit.length) return void uncovered.push(t.name);
    const w = t.weight != null && t.weight > 0 ? t.weight : 1;
    for (const n of hit) weights[n] += w / hit.length;
  });
  const covered = weights.filter((w) => w > 0);
  const floor = covered.length ? (covered.reduce((a, b) => a + b, 0) / covered.length) * FLOOR : 1;
  return { weights: weights.map((w) => Math.max(w, floor)), uncovered };
}

/** Enough of a module to see what it teaches, including its later sections */
const EXCERPT_CHARS = 3_000;

function moduleExcerpt(content: string): string {
  const text = content.replace(/\s+/g, ' ').trim();
  if (text.length <= EXCERPT_CHARS) return text;
  const head = Math.round(EXCERPT_CHARS * 0.6);
  return `${text.slice(0, head)} … ${text.slice(text.length - (EXCERPT_CHARS - head))}`;
}

async function matchTopics(topics: Array<{ name: string }>, modules: Mod[]): Promise<number[][]> {
  const prompt = `A past exam paper tests these topics. Say which of the course's modules teach each topic.

TOPICS:
${topics.map((t, i) => `${i + 1}. ${t.name}`).join('\n')}

MODULES:
${modules.map((m, i) => `${i + 1}. ${m.title} — ${moduleExcerpt(m.content)}`).join('\n')}

Only match a topic to a module whose text really covers it. If no module covers a topic, give an empty list.
Return valid JSON only: {"matches": [{"topic": 1, "modules": [2, 3]}]} using the numbers above.`;
  const reply = await aiService.completeJson<{ matches?: Array<{ topic?: number; modules?: number[] }> }>(prompt);
  const out: number[][] = topics.map(() => []);
  for (const m of reply.matches ?? []) {
    const t = Number(m.topic) - 1;
    if (Number.isInteger(t) && t >= 0 && t < topics.length && Array.isArray(m.modules)) {
      out[t] = m.modules.map((n) => Number(n) - 1);
    }
  }
  return out;
}

/**
 * Weight per module (same order as `modules`) and the topics nothing covers.
 * null when the paper has no topics or the mapping can't be made: the exam
 * then falls back to sharing questions by module size.
 */
export async function moduleWeights(
  courseId: string,
  pattern: ExamPattern,
  modules: Mod[]
): Promise<{ weights: number[]; uncovered: string[] } | null> {
  if (!pattern.topics?.length || !modules.length) return null;
  const signature = signatureOf(modules);
  const saved = (pattern as ExamPattern & { mapping?: TopicMapping }).mapping;
  if (saved?.signature === signature) {
    return { weights: modules.map((m) => saved.byModule[m.id] ?? 0), uncovered: saved.uncovered };
  }
  try {
    const topics = pattern.topics.slice(0, 30);
    const { weights, uncovered } = weighModules(topics, await matchTopics(topics, modules), modules.length);
    const mapping: TopicMapping = {
      signature,
      byModule: Object.fromEntries(modules.map((m, i) => [m.id, weights[i]])),
      uncovered,
    };
    await saveExamPattern(courseId, { ...pattern, mapping } as ExamPattern, { resetStudyViews: false });
    return { weights, uncovered };
  } catch (err) {
    console.warn('Topic weighting failed; sharing exam questions by module size:', err);
    return null;
  }
}

/** Make (or refresh) the mapping for a course's saved pattern; best effort */
export async function refreshWeights(courseId: string): Promise<void> {
  const { supabase } = await import('../lib/supabase.js');
  const [{ data: course }, { data: modules }] = await Promise.all([
    supabase.from('courses').select('exam_pattern').eq('id', courseId).maybeSingle(),
    supabase.from('modules').select('id, title, content').eq('course_id', courseId).order('module_order'),
  ]);
  const pattern = course?.exam_pattern as ExamPattern | null;
  if (pattern && modules?.length) await moduleWeights(courseId, pattern, modules);
}

/** Paper topics no current module covers; null when unknown or out of date */
export function gapsFor(pattern: ExamPattern | null | undefined, modules: Array<{ id: string }>): string[] | null {
  const mapping = pattern?.mapping;
  if (!mapping || mapping.signature !== signatureOf(modules)) return null;
  return mapping.uncovered;
}
