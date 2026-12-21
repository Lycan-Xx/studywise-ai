/**
 * The "Study view": the same module, restructured for revision. Unlike the
 * formatter it may reword, so the original stays available beside it.
 */
import { supabase } from '../lib/supabase.js';
import { aiService } from './AIService.js';
import { splitChunks } from './studyChunks.js';

const inFlight = new Map<string, Promise<string>>();

const prompt = (title: string, text: string) => `Restructure this section of a student's course material so it is easy to revise from.

MODULE: ${title}
SOURCE:
${text}

RULES:
- Use ONLY facts in the source. Keep every definition, rule, example, formula and number.
- Plain, simple English. Short paragraphs.
- Use whichever of these fit the content, as Markdown "##" headings: The idea, Definitions, Rules (numbered, each followed by its worked example), Compare (a table), Remember.
- Formulas as LaTeX between $ signs; chemical formulas with \\ce{}.
- NEVER silently correct the source. Where something looks wrong or garbled, keep what it says and add directly below it a line starting "> ⚠️ Check this:" saying what looks wrong and why.
- Drop page furniture and broken diagram placeholders.

Return valid JSON only: {"markdown": "..."}`;

async function build(moduleId: string, title: string, content: string): Promise<string> {
  const parts: string[] = [];
  for (const chunk of splitChunks(content)) {
    const reply = await aiService.completeJson<{ markdown?: string }>(prompt(title, chunk));
    const md = typeof reply.markdown === 'string' ? reply.markdown.trim() : '';
    // A very short answer means material was dropped or the reply was cut off
    if (md.length < chunk.length * 0.5) throw new Error('The study view came back incomplete. Please try again.');
    parts.push(md);
  }
  const study = parts.join('\n\n');
  const { error } = await supabase.from('modules').update({ study_content: study }).eq('id', moduleId);
  if (error) console.warn('Study view not saved — is migration 20261221130000 applied?', error.message);
  return study;
}

/** Saved copy if there is one, else generate. One generation per module at a time. */
export function studyView(module: { id: string; title: string; content: string; study_content?: string | null }) {
  if (module.study_content) return Promise.resolve(module.study_content);
  let job = inFlight.get(module.id);
  if (!job) {
    job = build(module.id, module.title, module.content).finally(() => inFlight.delete(module.id));
    inFlight.set(module.id, job);
  }
  return job;
}
