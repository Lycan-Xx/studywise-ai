/**
 * Helpers for turning a saved past-paper pattern into prompt text.
 *
 * Past questions are kept as templates to imitate closely (same wording
 * pattern, steps and traps; fresh numbers/names/details), not as questions to
 * avoid. Older saved patterns only have originalQuestions, so both shapes are
 * supported.
 */
import type { ExamPattern, ExamQuestionTemplate, PatternQuestionType } from './AIService.js';

function cleanText(value: unknown, max: number): string {
  if (typeof value !== 'string') return '';
  return value.replace(/\s+/g, ' ').trim().slice(0, max);
}

function pickEvenly<T>(items: T[], max: number): T[] {
  if (items.length <= max) return items;
  const out: T[] = [];
  for (let i = 0; i < max; i++) out.push(items[Math.floor((i * items.length) / max)]);
  return out;
}

/** Templates saved on a pattern, or the old flat originalQuestions as a fallback. */
export function patternTemplates(pattern: ExamPattern | null | undefined): ExamQuestionTemplate[] {
  if (!pattern) return [];
  const out: ExamQuestionTemplate[] = [];
  const seen = new Set<string>();

  const add = (value: unknown) => {
    if (typeof value === 'string') {
      const question = cleanText(value, 600);
      if (question.length < 8) return;
      const key = question.toLowerCase();
      if (seen.has(key)) return;
      seen.add(key);
      out.push({ question });
      return;
    }
    if (!value || typeof value !== 'object') return;
    const raw = value as Record<string, unknown>;
    const question = cleanText(raw.question ?? raw.stem ?? raw.text, 600);
    if (question.length < 8) return;
    const key = question.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    const rawType = String(raw.questionType ?? raw.question_type ?? raw.type ?? '').toLowerCase();
    const questionType: PatternQuestionType | undefined =
      rawType.includes('true') || rawType === 'tf' || rawType.includes('boolean')
        ? 'true-false'
        : rawType.includes('multiple') || rawType === 'mcq'
        ? 'multiple-choice'
        : undefined;
    const rawMarks = raw.marks ?? raw.marksEach ?? raw.marks_each;
    const marks = Number.isFinite(Number(rawMarks)) ? Math.max(0, Number(rawMarks)) : undefined;
    out.push({
      question,
      section: cleanText(raw.section ?? raw.sectionName ?? raw.section_name, 80) || undefined,
      topic: cleanText(raw.topic, 120) || undefined,
      questionType,
      marks,
      vary: cleanText(raw.vary ?? raw.changeHint ?? raw.change_hint ?? raw.change, 220) || undefined,
    });
  };

  if (Array.isArray(pattern.questionTemplates)) pattern.questionTemplates.forEach(add);
  if (out.length === 0 && Array.isArray(pattern.originalQuestions)) pattern.originalQuestions.forEach(add);
  return out.slice(0, 200);
}

/** Past questions formatted for the question-generation prompt. */
export function patternTemplateBlock(pattern: ExamPattern | null | undefined, max = 60): string {
  const templates = pickEvenly(patternTemplates(pattern), max);
  return templates
    .map((t, i) => {
      const meta = [
        t.section,
        t.questionType,
        t.marks != null ? `${t.marks} mark${t.marks === 1 ? '' : 's'}` : '',
        t.topic ? `topic: ${t.topic}` : '',
      ]
        .filter(Boolean)
        .join(' · ');
      const question = cleanText(t.question, 500);
      return `${i + 1}. ${meta ? `[${meta}] ` : ''}${question}${t.vary ? `\n   Variant hint: ${t.vary}` : ''}`;
    })
    .join('\n');
}

/** Compact exam-pattern briefing for study notes and simplified explanations. */
export function examPatternBrief(
  pattern: ExamPattern | null | undefined,
  opts: { maxTemplates?: number; maxChars?: number } = {}
): string {
  if (!pattern) return '';
  const maxTemplates = opts.maxTemplates ?? 10;
  const maxChars = opts.maxChars ?? 2400;
  const lines: string[] = [];

  const sections = Array.isArray(pattern.sections) ? pattern.sections : [];
  if (sections.length) {
    lines.push('Paper layout:');
    for (const s of sections.slice(0, 12)) {
      const name = cleanText(s.name, 80);
      const instruction = cleanText(s.instruction, 160);
      const style = cleanText(s.styleExample, 240);
      const marks = s.marksEach != null ? `, ${s.marksEach} mark${s.marksEach === 1 ? '' : 's'} each` : '';
      lines.push(
        `- ${name}: ${s.count} × ${s.questionType}${marks}` +
          `${instruction ? ` — ${instruction}` : ''}${style ? ` — e.g. ${style}` : ''}`
      );
    }
  }
  const styleNotes = cleanText(pattern.styleNotes, 600);
  if (styleNotes) lines.push(`Phrasing/style notes: ${styleNotes}`);

  const templates = pickEvenly(patternTemplates(pattern), maxTemplates);
  if (templates.length) {
    lines.push('Typical past questions (imitate their wording and steps, not their exact facts):');
    templates.forEach((t, i) => lines.push(`${i + 1}. ${cleanText(t.question, 360)}`));
  }

  let text = lines.join('\n');
  if (text.length > maxChars) text = `${text.slice(0, maxChars).trimEnd()}…`;
  return text;
}
