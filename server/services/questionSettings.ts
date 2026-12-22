/** A course's question settings, falling back to the student's profile defaults. */
import { supabase } from '../lib/supabase.js';

export const MAX_PER_MODULE = 30;
export const MAX_EXAM_QUESTIONS = 100;
export const DEFAULT_EXAM_QUESTIONS = 20;

/** The course's own values; null = not set */
export interface CourseQuestionSettings {
  question_type: 'mcq' | 'true_false' | 'mixed' | null;
  difficulty: 'easy' | 'medium' | 'hard' | null;
  questions_per_module: number | null;
  exam_question_count: number | null;
}

const COLUMNS = 'question_type, difficulty, questions_per_module, exam_question_count';

/** null when migration 20261221120000 isn't applied */
export async function courseQuestionSettings(courseId: string): Promise<CourseQuestionSettings | null> {
  const { data, error } = await supabase.from('courses').select(COLUMNS).eq('id', courseId).maybeSingle();
  if (error) return null;
  return (data as CourseQuestionSettings) ?? null;
}

/** Settings to generate with. Ownership of the course must already be checked. */
export async function questionSettings(courseId: string, userId: string) {
  const [course, { data: profile }] = await Promise.all([
    courseQuestionSettings(courseId),
    supabase
      .from('user_profiles')
      .select('default_question_type, default_difficulty, default_questions_per_module')
      .eq('id', userId)
      .maybeSingle(),
  ]);
  const type: string = course?.question_type ?? profile?.default_question_type ?? 'mixed';
  return {
    type,
    types: type === 'mcq' ? ['multiple-choice'] : type === 'true_false' ? ['true-false'] : ['multiple-choice', 'true-false'],
    difficulty: (course?.difficulty ?? profile?.default_difficulty ?? 'medium') as 'easy' | 'medium' | 'hard',
    perModule: Number(course?.questions_per_module ?? profile?.default_questions_per_module ?? 10),
    /** null = not chosen: a past paper's total, else DEFAULT_EXAM_QUESTIONS */
    examCount: course?.exam_question_count ?? null,
  };
}

/** Validate a PATCH body's question fields; returns the changes or a message */
export function readQuestionChanges(body: any): Record<string, string | number | null> | string {
  const out: Record<string, string | number | null> = {};
  const choice = (key: string, allowed: string[]) => {
    const v = body?.[key];
    if (v === undefined) return true;
    if (v !== null && !allowed.includes(v)) return false;
    out[key] = v;
    return true;
  };
  const count = (key: string, max: number) => {
    const v = body?.[key];
    if (v === undefined) return true;
    if (v !== null && !(Number.isInteger(v) && v >= 1 && v <= max)) return false;
    out[key] = v;
    return true;
  };
  if (!choice('question_type', ['mcq', 'true_false', 'mixed'])) return 'Unknown question type.';
  if (!choice('difficulty', ['easy', 'medium', 'hard'])) return 'Unknown difficulty.';
  if (!count('questions_per_module', MAX_PER_MODULE)) return `Questions per module must be 1 to ${MAX_PER_MODULE}.`;
  if (!count('exam_question_count', MAX_EXAM_QUESTIONS)) return `Exam questions must be 1 to ${MAX_EXAM_QUESTIONS}.`;
  return out;
}
