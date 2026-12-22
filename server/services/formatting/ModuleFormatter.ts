/**
 * Turns a module's extracted text into something pleasant to study from.
 *
 * Text extracted from PDFs and Word files arrives as hard-wrapped lines, or
 * (for older courses) one long line per module, so it renders as a wall of
 * text. Two layers fix that:
 *
 *   tidyText()      free and instant, in code: rejoins wrapped lines, rebuilds
 *                   paragraphs and bullet lists, marks heading-like lines.
 *                   Shown until the AI version is ready, and used whenever the
 *                   AI version is rejected.
 *   formatModule()  an AI pass that returns clean Markdown (sections, short
 *                   paragraphs, lists, tables, key terms in bold) plus 3-5 key
 *                   points. A fidelity check rejects any result that drops or
 *                   invents content.
 *
 * The original `modules.content` is never changed: questions are generated
 * from it and their source quotes point into it.
 */
import { supabase } from '../../lib/supabase.js';
import { aiService } from '../AIService.js';
import { runWithUsage } from '../../lib/usage.js';
import { createLogger } from '../../lib/logger.js';

const log = createLogger('format');

// ─── Free tidy-up ─────────────────────────────────────────────────────────────

const BULLET = /^\s*(?:[•●▪◦‣∙·■□➢➤►\-–*]|\(?\d{1,2}[.)]|\(?[a-z][.)]|\(?[ivx]{1,4}[.)])\s+/i;
const SENTENCE_END = /[.!?:;"”)\]]$/;

function isHeadingLine(line: string, prev: string, next: string): boolean {
  const t = line.trim();
  if (t.length < 3 || t.length > 80 || BULLET.test(t)) return false;
  if (/[.,;]$/.test(t)) return false;
  const words = t.split(/\s+/);
  if (words.length > 10) return false;
  const prevEnds = !prev.trim() || SENTENCE_END.test(prev.trim());
  const nextStarts = !next.trim() || /^[A-Z0-9•●▪\-–*(]/.test(next.trim());
  if (!prevEnds || !nextStarts) return false;
  const letters = t.replace(/[^A-Za-z]/g, '');
  const allCaps = letters.length >= 3 && letters === letters.toUpperCase();
  const numbered = /^(\d+(\.\d+)*|[IVX]+)[.)]?\s+[A-Z]/.test(t);
  const titleCase = words.filter((w) => /^[A-Z]/.test(w)).length >= Math.ceil(words.length * 0.6);
  return allCaps || numbered || (titleCase && words.length <= 8);
}

/** Split an over-long paragraph into chunks of a few sentences. */
function splitLongParagraph(p: string, max = 700): string[] {
  if (p.length <= max) return [p];
  const sentences = p.match(/[^.!?]+(?:[.!?]+["”)\]]*\s*|$)/g) ?? [p];
  const out: string[] = [];
  let cur = '';
  for (const s of sentences) {
    if (cur && (cur + s).length > max) {
      out.push(cur.trim());
      cur = '';
    }
    cur += s;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

export function tidyText(raw: string): string {
  if (!raw) return '';
  let text = raw
    .replace(/\r\n?/g, '\n')
    .replace(/\u00a0/g, ' ')
    .replace(/\u00ad/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .trim();

  // Already Markdown (e.g. an uploaded .md file): leave it alone
  if ((text.match(/^#{1,6} \S/gm) ?? []).length >= 2) return text;

  // One long line (older PDF courses): recover list items, then paragraphs
  const lines = text.split('\n');
  const avgLine = text.length / lines.length;
  if (avgLine > 400) {
    text = text
      .replace(/\s*([•●▪◦➢➤►])\s+/g, '\n$1 ')
      // Older Word extraction glued paragraphs together ("resilience.This paper"):
      // a sentence end directly followed by a capitalised word was a paragraph break
      .replace(/([a-z]{2}[.!?)])([A-Z][a-z])/g, '$1\n\n$2');
  }

  const out: string[] = [];
  let para = '';
  const flush = () => {
    // Blank line between pieces: a single newline would merge them again in Markdown
    if (para.trim()) for (const piece of splitLongParagraph(para.trim())) out.push(piece, '');
    para = '';
  };

  const all = text.split('\n');
  for (let i = 0; i < all.length; i++) {
    const line = all[i].trim();
    if (!line) {
      flush();
      continue;
    }
    if (BULLET.test(line)) {
      flush();
      const numbered = /^\(?\d{1,2}[.)]\s+/.test(line);
      const body = line.replace(BULLET, '');
      out.push(numbered ? `${line.match(/\d+/)![0]}. ${body}` : `- ${body}`);
      // Continuation lines of a wrapped bullet
      while (i + 1 < all.length && all[i + 1].trim() && !BULLET.test(all[i + 1]) && /^[a-z(]/.test(all[i + 1].trim())) {
        out[out.length - 1] += ' ' + all[++i].trim();
      }
      if (i + 1 < all.length && !BULLET.test(all[i + 1] ?? '')) out.push('');
      continue;
    }
    if (isHeadingLine(line, all[i - 1] ?? '', all[i + 1] ?? '') && !para) {
      flush();
      out.push(`### ${line.replace(/:$/, '')}`, '');
      continue;
    }
    // Rejoin a wrapped line; undo end-of-line hyphenation
    if (para.endsWith('-') && /^[a-z]/.test(line)) para = para.slice(0, -1) + line;
    else para = para ? `${para} ${line}` : line;
    // A short line ending a sentence closes the paragraph
    if (SENTENCE_END.test(line) && line.length < 60 && (all[i + 1] ?? '').trim() && /^[A-Z]/.test(all[i + 1].trim())) flush();
  }
  flush();
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

// ─── Fidelity check ───────────────────────────────────────────────────────────

/** Letters and digits only, so spacing and Markdown don't count as changes */
const letters = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

function trigrams(s: string): Map<string, number> {
  const m = new Map<string, number>();
  for (let i = 0; i + 3 <= s.length; i++) {
    const g = s.slice(i, i + 3);
    m.set(g, (m.get(g) ?? 0) + 1);
  }
  return m;
}

/**
 * How much of the original text survives (kept) and how much of the output is
 * new (added), compared as letter trigrams. Insensitive to spacing, line breaks
 * and Markdown, so separating glued words or adding list markers is not a
 * change, but dropped or invented sentences are.
 */
export function fidelity(original: string, formatted: string): { kept: number; added: number } {
  const a = trigrams(letters(original));
  const b = trigrams(letters(formatted));
  let total = 0;
  let kept = 0;
  for (const [g, n] of a) {
    total += n;
    kept += Math.min(n, b.get(g) ?? 0);
  }
  let outTotal = 0;
  let added = 0;
  for (const [g, n] of b) {
    outTotal += n;
    added += Math.max(0, n - (a.get(g) ?? 0));
  }
  return { kept: total ? kept / total : 1, added: outTotal ? added / outTotal : 0 };
}

/**
 * Paragraphs of the original (at least ~80 letters) that are largely missing
 * from the output. A total percentage can't catch a dropped paragraph in a
 * long module; this can, while still allowing a paragraph to lose a running
 * page header.
 */
export function missingParagraphs(original: string, formatted: string, minShare = 0.6): string[] {
  // 12-letter sequences are specific to a sentence; short ones recur across a
  // whole document on the same topic and would hide a dropped paragraph
  const N = 12;
  const shingles = (t: string) => {
    const set = new Set<string>();
    for (let i = 0; i + N <= t.length; i += 2) set.add(t.slice(i, i + N));
    return set;
  };
  const outLetters = letters(formatted);
  const out = new Set<string>();
  for (let i = 0; i + N <= outLetters.length; i++) out.add(outLetters.slice(i, i + N));
  return original
    .split(/\n{2,}/)
    .filter((para) => letters(para).length >= 80)
    .filter((para) => {
      const own = [...shingles(letters(para))];
      const present = own.filter((g) => out.has(g)).length;
      return present / own.length < minShare;
    });
}

/**
 * Overall limits. Page furniture (running headers, page numbers) may be
 * removed, which can be a fifth of a short PDF page; headings and list markers
 * may be added. Dropped paragraphs are caught by missingParagraphs.
 */
const MIN_KEPT = 0.75;
const MAX_ADDED = 0.12;

/** Ionic charges such as ^{3+} or ^-: the letter-based checks can't see the sign */
const charges = (s: string) => (s.match(/\^\{?\d*[+\-−]\}?/g) ?? []).map((c) => c.replace(/[{}]/g, '').replace('−', '-'));

export function lostCharges(original: string, formatted: string): boolean {
  const left = charges(formatted);
  return charges(original).some((c) => {
    const i = left.indexOf(c);
    if (i >= 0) left.splice(i, 1);
    return i < 0;
  });
}

// ─── AI formatting ────────────────────────────────────────────────────────────

/** ~2,500 tokens of output per chunk keeps well under the output cap */
const CHUNK_CHARS = 9000;

function chunks(text: string): string[] {
  if (text.length <= CHUNK_CHARS) return [text];
  const paras = text.split(/\n{2,}/);
  const out: string[] = [];
  let cur = '';
  for (const p of paras) {
    if (cur && cur.length + p.length > CHUNK_CHARS) {
      out.push(cur);
      cur = '';
    }
    cur = cur ? `${cur}\n\n${p}` : p;
  }
  if (cur) out.push(cur);
  return out;
}

function buildPrompt(moduleTitle: string, text: string, part: { n: number; of: number }, instructions?: string | null): string {
  const notes = instructions?.trim().slice(0, 1500);
  return `You are formatting study material so a student can read and revise it easily on a phone.
Module: "${moduleTitle}"${part.of > 1 ? ` (part ${part.n} of ${part.of})` : ''}
${notes ? `The student's notes about this course: "${notes}". Use them only to choose which key points to give and which terms to bold. They never change which text you keep: keep all of it.\n` : ''}
Rewrite the TEXT below as clean Markdown. Rules:
- Keep EVERY sentence, fact, number, name and example. Do not summarise, shorten, reword, correct or add information.
- The text was extracted from a PDF or Word file, so words, headings and paragraphs are sometimes glued together ("IntroductionRenewable energy has…") or split across lines. Restore the missing spaces and breaks.
- Allowed changes: fix broken line wraps and hyphenation; split long paragraphs into short ones (2-4 sentences); turn enumerations into bullet or numbered lists; turn tabular data into a Markdown table; add "### " section headings where the text has a heading-like line or a clear change of topic (max 6 words, using the text's own words); **bold** a key term where it is defined (at most one per paragraph).
- Copy everything between $ signs exactly as it is.
- Remove page furniture only: page numbers, repeated running headers/footers, "Page 3 of 10".
- Do not add the module title as a heading, but keep any text that follows it (an introduction often starts right after the title). Use only ### and #### headings. No code fences, no HTML, no emoji.
${part.n === 1 ? '- Also give 3-5 key points: one short sentence each, the most important ideas of this text, using its own facts.\n' : '- "keyPoints": [] for this part.\n'}
Reply with JSON only: {"keyPoints": ["..."], "markdown": "..."}

TEXT:
"""
${text}
"""`;
}

/** Like Promise.all over items.map(fn), with at most `limit` running at once; keeps order. */
async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

type Attempt =
  | { ok: true; md: string; reply: { markdown?: string; keyPoints?: unknown } }
  | { ok: false; reason: string; missing: string[] };

/** One AI formatting call plus the fidelity checks. */
async function formatOnce(prompt: string, original: string): Promise<Attempt> {
  const reply = await aiService.completeJson<{ markdown?: string; keyPoints?: unknown }>(prompt);
  const md = typeof reply.markdown === 'string' ? reply.markdown.replace(/^```(?:markdown)?\s*|\s*```$/g, '').trim() : '';
  if (!md) return { ok: false, reason: 'empty reply', missing: [] };
  const check = fidelity(original, md);
  const missing = missingParagraphs(original, md);
  if (check.kept < MIN_KEPT || check.added > MAX_ADDED || missing.length) {
    return {
      ok: false,
      reason: `kept ${(check.kept * 100).toFixed(0)}%, added ${(check.added * 100).toFixed(0)}%, ${missing.length} paragraph(s) missing`,
      missing,
    };
  }
  if (lostCharges(original, md)) return { ok: false, reason: 'a charge sign was lost', missing: [] };
  return { ok: true, md, reply };
}

export interface FormattedModule {
  markdown: string;
  keyPoints: string[];
  /** Chunks whose AI version failed the fidelity check and use the tidy version */
  fallbackChunks: number;
}

export async function formatModule(title: string, content: string, instructions?: string | null): Promise<FormattedModule> {
  const tidy = tidyText(content);
  if (content.trim().length < 300) return { markdown: tidy, keyPoints: [], fallbackChunks: 0 };

  const parts = chunks(tidy);
  const results = await mapLimit(
    parts,
    3,
    async (part, i) => {
      try {
        const prompt = buildPrompt(title, part, { n: i + 1, of: parts.length }, instructions);
        let attempt = await formatOnce(prompt, part);
        if (!attempt.ok && attempt.missing.length) {
          // One retry, naming what was left out
          const hint = attempt.missing.map((m) => `"${m.slice(0, 80)}…"`).join(', ');
          attempt = await formatOnce(
            `${prompt}\n\nIMPORTANT: a previous attempt left out text starting with ${hint}. Include ALL of the text.`,
            part
          );
        }
        if (!attempt.ok) {
          log.warn(`"${title.slice(0, 40)}" part ${i + 1}: AI version rejected (${attempt.reason})`);
          return { md: part, keyPoints: [] as string[], fallback: true };
        }
        const { md, reply } = attempt;
        const keyPoints = (Array.isArray(reply.keyPoints) ? reply.keyPoints : [])
          .filter((k): k is string => typeof k === 'string' && k.trim().length > 0)
          .map((k) => k.trim().slice(0, 220));
        return { md, keyPoints, fallback: false };
      } catch (err) {
        log.warn(`"${title.slice(0, 40)}" part ${i + 1}: AI formatting failed: ${err instanceof Error ? err.message : err}`);
        return { md: part, keyPoints: [] as string[], fallback: true };
      }
    }
  );

  return {
    markdown: results.map((r) => r.md).join('\n\n'),
    keyPoints: results.flatMap((r) => r.keyPoints).slice(0, 5),
    fallbackChunks: results.filter((r) => r.fallback).length,
  };
}

// ─── Per course ───────────────────────────────────────────────────────────────

/** A module stuck in 'pending' this long (server restarted mid-way) is retried */
const STALE_PENDING_MS = 10 * 60 * 1000;
const running = new Set<string>();

export function needsFormatting(m: { format_status?: string | null; updated_at?: string }): boolean {
  if (!m.format_status) return true;
  return m.format_status === 'pending' && !!m.updated_at && Date.now() - new Date(m.updated_at).getTime() > STALE_PENDING_MS;
}

/**
 * Format every module of a course that hasn't been formatted, two at a time,
 * in reading order. Runs in the background; safe to call repeatedly.
 */
export async function formatCourse(courseId: string, userId: string): Promise<void> {
  if (running.has(courseId)) return;
  running.add(courseId);
  try {
    await runWithUsage({ userId, feature: 'formatting', courseId }, async () => {
      const { data: course } = await supabase.from('courses').select('user_context').eq('id', courseId).maybeSingle();
      const instructions: string | null = course?.user_context ?? null;
      const { data: modules, error } = await supabase
        .from('modules')
        .select('id, title, content, format_status, updated_at')
        .eq('course_id', courseId)
        .order('module_order');
      if (error) {
        // Migration 20261208090100 not applied yet: nothing to do
        if (!/format_status/.test(error.message)) log.warn(`Could not load modules of ${courseId.slice(0, 8)}: ${error.message}`);
        return;
      }
      const todo = (modules ?? []).filter(needsFormatting);
      if (!todo.length) return;

      await supabase.from('modules').update({ format_status: 'pending' }).in('id', todo.map((m) => m.id));
      const started = Date.now();
      let next = 0;
      const worker = async () => {
        while (next < todo.length) {
          const m = todo[next++];
          try {
            const f = await formatModule(m.title, m.content ?? '', instructions);
            await supabase
              .from('modules')
              .update({
                formatted_content: f.markdown,
                key_points: f.keyPoints.length ? f.keyPoints : null,
                format_status: 'done',
                formatted_at: new Date().toISOString(),
              })
              .eq('id', m.id);
          } catch (err) {
            log.warn(`Formatting "${m.title.slice(0, 40)}" failed: ${err instanceof Error ? err.message : err}`);
            await supabase.from('modules').update({ format_status: 'failed' }).eq('id', m.id);
          }
        }
      };
      await Promise.all([worker(), worker()]);
      log.info(`Formatted ${todo.length} module(s) of course ${courseId.slice(0, 8)} in ${((Date.now() - started) / 1000).toFixed(1)} s`);
    });
  } finally {
    running.delete(courseId);
  }
}
