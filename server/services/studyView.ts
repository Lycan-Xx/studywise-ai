/**
 * The "Study view": the same module, restructured for revision. Unlike the
 * formatter it may reword, so the original stays available beside it.
 */
import { supabase } from '../lib/supabase.js';
import { aiService, type ExamPattern } from './AIService.js';
import { examPatternBrief } from './examPatternPrompt.js';
import { splitChunks } from './studyChunks.js';

const inFlight = new Map<string, Promise<string>>();

const prompt = (
  title: string,
  text: string,
  context: string | null,
  pattern: ExamPattern | null,
  part: number,
  total: number
) => {
  const contextLine = context?.trim()
    ? `WHAT THE STUDENT ASKED FOR (follow this for tone, level and focus; it never overrides the source facts):\n${context.trim().slice(0, 2000)}\n\n`
    : '';
  const patternBrief = examPatternBrief(pattern, { maxTemplates: 10, maxChars: 2200 });
  const patternLine = patternBrief
    ? `HOW THIS COURSE'S EXAM ASKS QUESTIONS (use this only to shape the "Exam focus" section and the style of worked examples; do not add facts beyond the source):\n${patternBrief}\n\n`
    : '';
  const partLine =
    total <= 1
      ? ''
      : part === 1
      ? `This is part 1 of ${total} of the module. Give the overview and big idea here, covering only this part's text; the other parts follow.\n\n`
      : `This is part ${part} of ${total} of the same module. Continue the explanation without repeating the module title, a general overview, or earlier "The big idea"/"Simple analogy" headings. Do not restart the topic; use only the headings that fit this part's content.\n\n`;

  return `Restructure this section of a student's course material so a regular student who finds conventional study hard can understand it and pass their exam. Be a patient tutor: explain simply with everyday analogies and concrete examples, rather than adding more content or complexity.

MODULE: ${title}
${partLine}${contextLine}${patternLine}SOURCE:
${text}

RULES:
- Use only the facts in the source. Do not add new curriculum facts, subtopics or advanced detail. Keep every definition, rule, example, formula and number from this part.
- Use short sentences and short paragraphs in plain everyday English. Explain technical words the first time they appear.
- Lead with the main idea (for part 1), then add one short everyday analogy or memory hook where it helps. Label analogies clearly ("Think of it like…") and keep them separate from the real facts; never let an analogy replace a definition.
- Use whichever Markdown "##" headings fit the content and this part, in this order where sensible: The big idea, Simple analogy, What you need to know, Worked example, Exam focus, Common mistakes, Remember. Skip any heading that does not fit this part.
- For the worked example, walk through a simple step-by-step example from the source (or a very simple illustration of a source rule) and show the thinking.
- Exam focus: say how this is likely to be asked and what to look for. When the exam pattern above is given, mirror its wording style, command words, question types and traps (e.g. "the paper asks you to calculate…" or "definitions are asked as…"), while keeping every fact grounded in the source. Remember: up to three short takeaway sentences for quick revision.
- Prefer clarity over completeness of wording: remove repetition and filler, but do not drop a fact, definition, formula, example or number from the source.
- Formulas as LaTeX between $ signs; chemical formulas with \\ce{}.
- NEVER silently correct the source. Where something looks wrong or garbled, keep what it says and add directly below it a line starting "> ⚠️ Check this:" saying what looks wrong and why.
- Drop page furniture and broken diagram placeholders.

Return valid JSON only: {"markdown": "..."}`;
};

async function build(
  moduleId: string,
  title: string,
  content: string,
  context: string | null,
  pattern: ExamPattern | null
): Promise<string> {
  const parts: string[] = [];
  const chunks = splitChunks(content);
  for (let i = 0; i < chunks.length; i++) {
    const chunk = chunks[i];
    const reply = await aiService.completeJson<{ markdown?: string }>(
      prompt(title, chunk, context, pattern, i + 1, chunks.length)
    );
    const md = typeof reply.markdown === 'string' ? reply.markdown.trim() : '';
    // A very short answer means material was dropped or the reply was cut off.
    // Simplified notes may be shorter than the original, so allow some room.
    if (md.length < chunk.length * 0.4) throw new Error('The simplified explanation came back incomplete. Please try again.');
    parts.push(md);
  }
  const study = parts.join('\n\n');
  const { error } = await supabase.from('modules').update({ study_content: study }).eq('id', moduleId);
  if (error) console.warn('Study view not saved — is migration 20261221130000 applied?', error.message);
  return study;
}

/** Saved copy if there is one, else generate. One generation per module at a time. */
export function studyView(
  module: { id: string; title: string; content: string; study_content?: string | null },
  context?: string | null,
  pattern?: ExamPattern | null
) {
  if (module.study_content) return Promise.resolve(module.study_content);
  let job = inFlight.get(module.id);
  if (!job) {
    job = build(module.id, module.title, module.content, context ?? null, pattern ?? null).finally(() =>
      inFlight.delete(module.id)
    );
    inFlight.set(module.id, job);
  }
  return job;
}
