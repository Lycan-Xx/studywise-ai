// Deterministic document → module splitting.
//
// Splitting used to be done by asking the model to re-emit the whole document,
// verbatim, as JSON. That made generated output the size of the input (the most
// expensive token type, and far beyond any output cap), so it usually failed
// and the course collapsed into one "Full Content" module.
//
// This module does the split in code instead:
//   1. With detected headings: cut the text at each boundary heading.
//   2. Without: cut at paragraph/sentence breaks into roughly equal parts.
// Then tiny sections are merged, oversized ones subdivided, and the count capped.
// Every character of the input lands in exactly one section, in order.
// Sections without a heading get title = null; the caller names them.

export interface HeadingHint {
  text: string;
  /** 1 = major, 2 = section, 3 = subsection */
  level: number;
  /** Character offset reported by the client (used only if the text can't be found) */
  position: number;
}

export type HeadingDetectionMethod = "html" | "markdown" | "heuristic" | "none";

export interface SplitSection {
  /** Heading text, or null when the section needs a generated title */
  title: string | null;
  content: string;
}

/** Working form: all headings merged into the section, so none are lost */
interface Section {
  titles: string[];
  content: string;
}

export interface SplitLimits {
  /** Sections shorter than this are merged into a neighbour */
  minChars: number;
  /** Preferred size when chunking text without headings */
  targetChars: number;
  /** Sections longer than this are subdivided */
  maxChars: number;
  /** Upper bound on modules per course */
  maxModules: number;
}

export const SPLIT_LIMITS: SplitLimits = {
  /** ~250 words: too little text to write a meaningful module test from */
  minChars: 1_500,
  /** ~1,300 words */
  targetChars: 8_000,
  /** Keeps per-module test prompts small */
  maxChars: 16_000,
  maxModules: 12,
};

/** Module length a student can choose when rebuilding a course */
export type ModuleLength = "short" | "standard" | "long";

export const MODULE_LENGTHS: Record<ModuleLength, SplitLimits> = {
  // ~5 min reads: suits revising on a phone in short sessions
  short: { minChars: 800, targetChars: 4_000, maxChars: 8_000, maxModules: 24 },
  standard: SPLIT_LIMITS,
  // Fewer, longer modules: suits reading a chapter at a time
  long: { minChars: 3_000, targetChars: 14_000, maxChars: 28_000, maxModules: 8 },
};

export function isModuleLength(value: unknown): value is ModuleLength {
  return value === "short" || value === "standard" || value === "long";
}

/**
 * Limits scaled to a document's length. With the standard minimums (~1,500
 * chars) a five-page summary collapses into one or two modules; short texts get
 * proportionally smaller sections instead. Long documents keep the given limits.
 */
export function adaptiveLimits(contentLength: number, limits: SplitLimits = SPLIT_LIMITS): SplitLimits {
  const targetChars = Math.max(1_200, Math.min(limits.targetChars, Math.round(contentLength / 5)));
  const minChars = Math.max(300, Math.min(limits.minChars, Math.round(contentLength / 16)));
  const maxChars = Math.max(minChars * 2, Math.min(limits.maxChars, targetChars * 2));
  return { ...limits, minChars, targetChars, maxChars };
}

export function splitIntoSections(
  content: string,
  headings: HeadingHint[] = [],
  method: HeadingDetectionMethod = "none",
  limits: SplitLimits = SPLIT_LIMITS
): SplitSection[] {
  if (!content.trim()) return [];

  let sections =
    method !== "none" ? splitAtHeadings(content, headings, limits) : null;
  if (!sections || sections.length < 2) {
    sections = chunkText(content, limits.targetChars).map((c) => ({ titles: [], content: c }));
  }

  sections = subdivideLarge(sections, limits);
  sections = mergeSmall(sections, limits);
  sections = capCount(sections, limits.maxModules);

  return sections
    .map((s) => ({ title: combineTitles(s.titles), content: s.content.trim() }))
    .filter((s) => s.content.length > 0);
}

/** "A", "A & B", "A, B & C", or "A – D" for longer runs of merged headings. */
function combineTitles(titles: string[]): string | null {
  if (titles.length === 0) return null;
  if (titles.length === 1) return titles[0];
  if (titles.length <= 3) return `${titles.slice(0, -1).join(", ")} & ${titles[titles.length - 1]}`;
  return `${titles[0]} – ${titles[titles.length - 1]}`;
}

// ── Heading-based split ────────────────────────────────────────────────────

function splitAtHeadings(content: string, headings: HeadingHint[], limits: SplitLimits): Section[] | null {
  if (headings.length < 2) return null;

  // Boundary level: the shallowest level that yields at least two boundaries.
  // e.g. one H1 document title + several H2s → split at H1 and H2.
  const levels = Array.from(new Set(headings.map((h) => h.level))).sort((a, b) => a - b);
  const boundaryLevel = levels.find((l) => headings.filter((h) => h.level <= l).length >= 2);
  if (boundaryLevel === undefined) return null;

  // Re-locate each heading in the text. Client offsets can drift (e.g. DOCX
  // innerText vs. HTML), so search forward for the heading text first.
  const anchors: { title: string; start: number }[] = [];
  let cursor = 0;
  for (const h of headings) {
    if (h.level > boundaryLevel) continue;
    const text = h.text.trim();
    if (!text) continue;
    let idx = content.indexOf(text, cursor);
    if (idx === -1 && h.position >= cursor && h.position < content.length) idx = h.position;
    if (idx === -1) continue;
    cursor = idx + text.length;
    // A Markdown heading ("## Title") starts at its line, not at the title text
    const lineStart = content.lastIndexOf('\n', idx - 1) + 1;
    if (/^#{1,6}[ \t]+$/.test(content.slice(lineStart, idx))) idx = lineStart;
    anchors.push({ title: text, start: idx });
  }
  if (anchors.length < 2) return null;

  const sections: Section[] = [];
  const preamble = content.slice(0, anchors[0].start);
  if (preamble.trim().length >= limits.minChars) {
    sections.push({ titles: [], content: preamble });
  } else {
    anchors[0].start = 0; // fold a short preamble into the first section
  }

  anchors.forEach((a, i) => {
    const end = i + 1 < anchors.length ? anchors[i + 1].start : content.length;
    sections.push({ titles: [a.title], content: content.slice(a.start, end) });
  });
  return sections;
}

// ── Size-based chunking ────────────────────────────────────────────────────

/** Split text into ~equal chunks of about `target` chars, cutting at natural breaks. */
export function chunkText(text: string, target: number): string[] {
  const count = Math.max(1, Math.round(text.length / target));
  if (count === 1) return [text];

  const size = text.length / count;
  const chunks: string[] = [];
  let start = 0;
  for (let i = 1; i < count; i++) {
    const cut = findBreak(text, Math.round(i * size), Math.round(size * 0.3), start);
    if (cut <= start) continue;
    chunks.push(text.slice(start, cut));
    start = cut;
  }
  chunks.push(text.slice(start));
  return chunks;
}

/**
 * Find the best cut point near `ideal`, within ±window, never at or before `min`.
 * Preference: paragraph break > line break > sentence end > any whitespace.
 * Returns the index where the next chunk starts.
 */
function findBreak(text: string, ideal: number, window: number, min: number): number {
  const lo = Math.max(min + 1, ideal - window);
  const hi = Math.min(text.length - 1, ideal + window);
  const patterns: RegExp[] = [/\n\s*\n/g, /\n/g, /[.!?]["')\]]?\s/g, /\s/g];

  for (const re of patterns) {
    let best = -1;
    re.lastIndex = lo;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) && m.index <= hi) {
      const cut = m.index + m[0].length;
      if (best === -1 || Math.abs(cut - ideal) < Math.abs(best - ideal)) best = cut;
    }
    if (best !== -1) return best;
  }
  return ideal;
}

// ── Normalisation passes ───────────────────────────────────────────────────

function subdivideLarge(sections: Section[], limits: SplitLimits): Section[] {
  const out: Section[] = [];
  for (const s of sections) {
    if (s.content.length <= limits.maxChars) {
      out.push(s);
      continue;
    }
    const parts = chunkText(s.content, limits.targetChars);
    const base = combineTitles(s.titles);
    // The first part keeps the section's own heading; later parts are named
    // from their content by the caller, which fits them better than "(part 2)"
    parts.forEach((p, i) => out.push({ titles: base && i === 0 ? [base] : [], content: p }));
  }
  return out;
}

function mergeSmall(sections: Section[], limits: SplitLimits): Section[] {
  const isSmall = (s: Section) => s.content.trim().length < limits.minChars;
  const out: Section[] = [];
  for (const s of sections) {
    const prev = out[out.length - 1];
    // Grow a too-small section forward until it reaches minChars, then start a new one.
    if (prev && isSmall(prev)) out[out.length - 1] = merge(prev, s);
    else out.push(s);
  }
  // A small trailing section has nothing after it to absorb: fold it backwards.
  if (out.length > 1 && isSmall(out[out.length - 1])) {
    const last = out.pop()!;
    out[out.length - 1] = merge(out[out.length - 1], last);
  }
  return out;
}

function capCount(sections: Section[], max: number): Section[] {
  const out = [...sections];
  while (out.length > max) {
    // Merge the adjacent pair with the smallest combined size
    let best = 0;
    for (let i = 1; i < out.length - 1; i++) {
      if (out[i].content.length + out[i + 1].content.length <
          out[best].content.length + out[best + 1].content.length) best = i;
    }
    out.splice(best, 2, merge(out[best], out[best + 1]));
  }
  return out;
}

function merge(a: Section, b: Section): Section {
  return { titles: [...a.titles, ...b.titles], content: a.content + b.content };
}
