/**
 * Personalised analysis of one submitted test.
 *
 * The facts are worked out in code first (which questions were missed,
 * guessed or flagged, timing, question-type accuracy, score history, weakest
 * modules) and the AI is asked to interpret them, citing question numbers.
 * The AI never has to infer the facts, so it has no room for generic advice.
 * If no AI provider is available, a plain analysis is built from the same facts.
 *
 * Started in the background right after a test is submitted; the summary page
 * shows it when `test_results.insights_status` becomes 'ready'.
 */
import { supabase } from '../../lib/supabase.js';
import { aiService } from '../AIService.js';
import { createLogger } from '../../lib/logger.js';
import { difficultyOption } from '../../../shared/difficulty.js';

const log = createLogger('analysis');

// ─── Types ────────────────────────────────────────────────────────────────────

interface QuestionFact {
  n: number; // 1-based, as shown on the summary page
  id: string;
  type: 'mcq' | 'true_false';
  question: string;
  options: string[];
  correct: string;
  answer: string;
  isCorrect: boolean;
  unanswered: boolean;
  flagged: boolean;
  seconds: number | null;
  source: string;
  explanation: string;
}

export interface AnalysisFacts {
  score: number;
  correct: number;
  total: number;
  unanswered: number[];
  byType: Record<string, { correct: number; total: number }>;
  timing: { available: boolean; medianSeconds: number | null; quickWrong: number[]; slowWrong: number[] };
  flagged: { questions: number[]; wrong: number[] };
  history: { previousScores: number[]; change: number | null };
  weakestModules: Array<{ title: string; average: number }>;
}

export interface TestAnalysis {
  version: 2;
  source: 'ai' | 'basic';
  generatedAt: string;
  headline: string;
  summary: string;
  patterns: Array<{ title: string; detail: string }>;
  strengths: string[];
  mistakes: Array<{ question: number; questionId: string; concept: string; whyWrong: string; explanation: string; example?: string }>;
  nextSteps: Array<{ action: string; why: string }>;
  facts: AnalysisFacts;
}

interface Context {
  isExam: boolean;
  courseTitle: string;
  moduleTitle: string | null;
  learnerContext: string | null;
  learningGoal: string | null;
  difficulty: string | null;
}

// ─── Loading ──────────────────────────────────────────────────────────────────

const norm = (v: unknown) => String(v ?? '').trim().toLowerCase();

async function load(testId: string, userId: string) {
  const [{ data: result }, { data: test }, { data: questions }, { data: answers }] = await Promise.all([
    supabase.from('test_results').select('*').eq('test_id', testId).eq('user_id', userId).maybeSingle(),
    supabase.from('tests').select('id, module_id, course_id, is_exam, difficulty').eq('id', testId).eq('user_id', userId).maybeSingle(),
    supabase.from('questions').select('*').eq('test_id', testId).order('question_order'),
    supabase.from('user_answers').select('*').eq('test_id', testId).eq('user_id', userId),
  ]);
  if (!result || !test || !questions?.length) return null;

  const courseId: string | null = test.course_id ?? result.course_id ?? null;
  const [{ data: course }, { data: module }, { data: profile }, { data: courseResults }, { data: modules }] = await Promise.all([
    courseId
      ? supabase.from('courses').select('title, user_context').eq('id', courseId).maybeSingle()
      : Promise.resolve({ data: null as any }),
    test.module_id
      ? supabase.from('modules').select('title').eq('id', test.module_id).maybeSingle()
      : Promise.resolve({ data: null as any }),
    supabase.from('user_profiles').select('learning_goal').eq('id', userId).maybeSingle(),
    courseId
      ? supabase
          .from('test_results')
          .select('test_id, module_id, score_percentage, completed_at, tests!inner(is_exam)')
          .eq('user_id', userId)
          .eq('course_id', courseId)
          .order('completed_at')
      : Promise.resolve({ data: [] as any[] }),
    courseId
      ? supabase.from('modules').select('id, title, module_order').eq('course_id', courseId)
      : Promise.resolve({ data: [] as any[] }),
  ]);

  return { result, test, questions, answers: answers ?? [], course, module, profile, courseResults: courseResults ?? [], modules: modules ?? [] };
}

type Loaded = NonNullable<Awaited<ReturnType<typeof load>>>;

// ─── Facts ────────────────────────────────────────────────────────────────────

function median(values: number[]): number | null {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

function buildFacts(d: Loaded): { facts: AnalysisFacts; questions: QuestionFact[] } {
  const answerByQ = new Map(d.answers.map((a: any) => [a.question_id, a]));
  const questions: QuestionFact[] = d.questions.map((q: any, i: number) => {
    const a: any = answerByQ.get(q.id);
    const answer = String(a?.user_answer ?? '');
    return {
      n: i + 1,
      id: q.id,
      type: q.question_type === 'true_false' ? 'true_false' : 'mcq',
      question: String(q.question_text ?? ''),
      options: Array.isArray(q.options) ? q.options.map(String) : [],
      correct: String(q.correct_answer ?? ''),
      answer,
      isCorrect: a ? !!a.is_correct : false,
      unanswered: !answer.trim(),
      flagged: !!a?.flagged,
      seconds: typeof a?.time_spent_seconds === 'number' ? a.time_spent_seconds : null,
      source: String(q.source_text ?? ''),
      explanation: String(q.explanation ?? ''),
    };
  });

  const byType: AnalysisFacts['byType'] = {};
  for (const q of questions) {
    const t = (byType[q.type] ??= { correct: 0, total: 0 });
    t.total++;
    if (q.isCorrect) t.correct++;
  }

  // Older tests stored the average time on every answer; only varying times are real
  const times = questions.map((q) => q.seconds).filter((s): s is number => s !== null);
  const timingAvailable = times.length >= 3 && new Set(times).size > 1;
  const med = timingAvailable ? median(times) : null;
  const answeredWrong = questions.filter((q) => !q.isCorrect && !q.unanswered);
  const quickWrong = med ? answeredWrong.filter((q) => q.seconds !== null && q.seconds < Math.max(4, med * 0.5)).map((q) => q.n) : [];
  const slowWrong = med ? answeredWrong.filter((q) => q.seconds !== null && q.seconds > med * 1.75).map((q) => q.n) : [];

  // Earlier attempts at the same module test (or earlier final exams of this course)
  const isExam = !!d.test.is_exam;
  const earlier = d.courseResults.filter((r: any) => {
    if (r.test_id === d.test.id) return false;
    if (new Date(r.completed_at) >= new Date(d.result.completed_at)) return false;
    const rIsExam = Array.isArray(r.tests) ? r.tests[0]?.is_exam : r.tests?.is_exam;
    return isExam ? !!rIsExam : r.module_id === d.test.module_id && !rIsExam;
  });
  const previousScores = earlier.map((r: any) => Math.round(Number(r.score_percentage)));
  const score = Math.round(Number(d.result.score_percentage));

  // Average per module across the course, weakest first (needs ≥ 2 modules tested)
  const titleById = new Map(d.modules.map((m: any) => [m.id, m.title]));
  const perModule = new Map<string, number[]>();
  for (const r of d.courseResults as any[]) {
    if (!r.module_id) continue;
    (perModule.get(r.module_id) ?? perModule.set(r.module_id, []).get(r.module_id)!).push(Number(r.score_percentage));
  }
  const weakestModules =
    perModule.size >= 2
      ? [...perModule.entries()]
          .map(([id, s]) => ({ title: String(titleById.get(id) ?? 'A module'), average: Math.round(s.reduce((a, b) => a + b, 0) / s.length) }))
          .sort((a, b) => a.average - b.average)
          .slice(0, 3)
      : [];

  return {
    questions,
    facts: {
      score,
      correct: questions.filter((q) => q.isCorrect).length,
      total: questions.length,
      unanswered: questions.filter((q) => q.unanswered).map((q) => q.n),
      byType,
      timing: { available: timingAvailable, medianSeconds: med === null ? null : Math.round(med), quickWrong, slowWrong },
      flagged: { questions: questions.filter((q) => q.flagged).map((q) => q.n), wrong: questions.filter((q) => q.flagged && !q.isCorrect).map((q) => q.n) },
      history: { previousScores, change: previousScores.length ? score - previousScores[previousScores.length - 1] : null },
      weakestModules,
    },
  };
}

// ─── Prompt ───────────────────────────────────────────────────────────────────

const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s);

function buildPrompt(ctx: Context, facts: AnalysisFacts, questions: QuestionFact[]): string {
  const wrong = questions.filter((q) => !q.isCorrect);
  const right = questions.filter((q) => q.isCorrect);
  const typeLine = Object.entries(facts.byType)
    .map(([t, v]) => `${t === 'mcq' ? 'multiple choice' : 'true/false'} ${v.correct}/${v.total}`)
    .join(', ');

  const factLines = [
    `Score: ${facts.score}% (${facts.correct}/${facts.total})`,
    `By question type: ${typeLine}`,
    facts.unanswered.length ? `Left unanswered: Q${facts.unanswered.join(', Q')}` : null,
    facts.timing.available
      ? `Typical time per question: ${facts.timing.medianSeconds}s.` +
        (facts.timing.quickWrong.length ? ` Answered wrong unusually fast (possible guess or misread): Q${facts.timing.quickWrong.join(', Q')}.` : '') +
        (facts.timing.slowWrong.length ? ` Answered wrong after a long time (genuine difficulty): Q${facts.timing.slowWrong.join(', Q')}.` : '')
      : null,
    facts.flagged.questions.length
      ? `Flagged as unsure: Q${facts.flagged.questions.join(', Q')}${facts.flagged.wrong.length ? `; of these wrong: Q${facts.flagged.wrong.join(', Q')}` : '; all of them right'}`
      : null,
    facts.history.previousScores.length
      ? `Earlier attempts at this ${ctx.isExam ? 'exam' : 'module test'}: ${facts.history.previousScores.join('%, ')}% → now ${facts.score}%`
      : `First attempt at this ${ctx.isExam ? 'exam' : 'module test'}`,
    facts.weakestModules.length
      ? `Lowest module averages in this course: ${facts.weakestModules.map((m) => `"${m.title}" ${m.average}%`).join(', ')}`
      : null,
  ].filter(Boolean);

  const wrongBlock = wrong
    .slice(0, 15)
    .map((q) =>
      [
        `Q${q.n} (${q.type === 'mcq' ? 'multiple choice' : 'true/false'}${q.flagged ? ', flagged unsure' : ''}${q.seconds !== null && facts.timing.available ? `, ${q.seconds}s` : ''})`,
        `  Question: ${clip(q.question, 400)}`,
        q.options.length ? `  Options: ${q.options.map((o) => clip(o, 160)).join(' | ')}` : null,
        `  Student answered: ${q.unanswered ? '(nothing)' : clip(q.answer, 200)}`,
        `  Correct answer: ${clip(q.correct, 200)}`,
        q.source ? `  From the study material: "${clip(q.source, 450)}"` : null,
        q.explanation ? `  Explanation on file: ${clip(q.explanation, 300)}` : null,
      ]
        .filter(Boolean)
        .join('\n')
    )
    .join('\n\n');

  const rightBlock = right.map((q) => `Q${q.n}: ${clip(q.question, 140)}`).join('\n');

  const subject = ctx.isExam
    ? `the final exam of the course "${ctx.courseTitle}"`
    : `a test on the module "${ctx.moduleTitle ?? 'Module'}" of the course "${ctx.courseTitle}"`;

  return `You are a patient study coach reviewing one student's answers on ${subject}${ctx.difficulty ? ` (question level: ${difficultyOption(ctx.difficulty).label})` : ''}.
${ctx.learningGoal ? `The student describes themselves as: ${ctx.learningGoal}.\n` : ''}${ctx.learnerContext ? `What the student said about this course: "${clip(ctx.learnerContext, 300)}"\n` : ''}
FACTS (computed exactly; do not contradict or recompute them)
${factLines.map((l) => `- ${l}`).join('\n')}

QUESTIONS ANSWERED WRONG OR LEFT BLANK
${wrongBlock || '(none, every answer was right)'}

QUESTIONS ANSWERED RIGHT
${rightBlock || '(none)'}

Write the analysis as JSON only, in this shape:
{
  "headline": "One sentence about THIS attempt that names the specific topic(s) involved. No praise filler.",
  "summary": "2-3 sentences: what this result shows about the student's understanding, using the facts above (trend, timing, flags) where they matter.",
  "patterns": [{ "title": "short label", "detail": "1-2 sentences, citing question numbers like Q3 and Q7" }],
  "strengths": ["what they clearly know, citing question numbers"],
  "mistakes": [{
    "question": 3,
    "concept": "the idea being tested, max 6 words",
    "whyWrong": "why the chosen answer is wrong, and what confusion it suggests. If left blank, say what to recall. Use plain everyday words a regular student understands.",
    "explanation": "the correct idea in plain words, 2-3 sentences, not copying the study material's wording. No exam-board jargon; explain any technical word simply.",
    "example": "one concrete, everyday example or analogy that makes it stick (always include this)"
  }],
  "nextSteps": [{ "action": "a concrete step naming the topic or passage to revisit", "why": "which questions it fixes" }]
}

Rules:
- Ground everything in the facts and questions above. Never invent material that is not in them.
- Cite question numbers (Q3) wherever you make a claim.
- "mistakes": one entry per wrong or blank question listed above, in order.
- "patterns": 1-3 real patterns only (e.g. the same concept missed twice, quick wrong answers suggesting misreading, true/false much weaker than multiple choice, flags that were justified). Return [] if there is no genuine pattern.
- "strengths": 1-3 items; [] if nothing was answered right.
- "nextSteps": 2-4 items. Banned: generic advice such as "review your notes", "practise more", "get enough sleep", "use flashcards" unless tied to a named topic and questions.
- If every answer was right: "mistakes": [], and next steps that stretch the student (a harder difficulty, the next module, or the final exam).
- Write to the student as "you". Direct and encouraging, never patronising. Keep the tone of a patient tutor for a regular student who finds conventional study hard: simple words, short sentences, everyday analogies.`;
}

// ─── Fallback (no AI) ─────────────────────────────────────────────────────────

function basicAnalysis(ctx: Context, facts: AnalysisFacts, questions: QuestionFact[]): Omit<TestAnalysis, 'version' | 'source' | 'generatedAt' | 'facts'> {
  const wrong = questions.filter((q) => !q.isCorrect);
  const topic = ctx.isExam ? ctx.courseTitle : (ctx.moduleTitle ?? 'this module');
  const patterns: TestAnalysis['patterns'] = [];
  if (facts.timing.quickWrong.length >= 2) {
    patterns.push({ title: 'Answering too quickly', detail: `Q${facts.timing.quickWrong.join(', Q')} were answered wrong much faster than your usual pace. Read each option fully before choosing.` });
  }
  if (facts.flagged.wrong.length) {
    patterns.push({ title: 'Your doubts were right', detail: `You flagged Q${facts.flagged.wrong.join(', Q')} as unsure and got them wrong. Those are the topics to revisit first.` });
  }
  return {
    headline:
      wrong.length === 0
        ? `You answered every question on ${topic} correctly.`
        : `You missed ${wrong.length} of ${facts.total} questions on ${topic}.`,
    summary:
      facts.history.change !== null
        ? `That is ${facts.history.change >= 0 ? 'up' : 'down'} ${Math.abs(facts.history.change)} points from your last attempt.`
        : 'This was your first attempt.',
    patterns,
    strengths: questions.filter((q) => q.isCorrect).slice(0, 3).map((q) => `Q${q.n}: ${clip(q.question, 100)}`),
    mistakes: wrong.slice(0, 15).map((q) => ({
      question: q.n,
      questionId: q.id,
      concept: clip(q.question, 60),
      whyWrong: q.unanswered ? 'Left blank.' : `You chose "${clip(q.answer, 80)}"; the answer is "${clip(q.correct, 80)}".`,
      explanation: q.explanation || (q.source ? `The material says: "${clip(q.source, 300)}"` : ''),
    })),
    nextSteps: wrong.length
      ? [{ action: `Re-read the passages quoted under the questions you missed, then retake this ${ctx.isExam ? 'exam' : 'test'}.`, why: `It covers Q${wrong.map((q) => q.n).join(', Q')}.` }]
      : [{ action: ctx.isExam ? 'Try the exam again at a harder difficulty.' : 'Move on to the next module, or try this test at a harder difficulty.', why: 'You have this material down.' }],
  };
}

// ─── Normalising the AI reply ─────────────────────────────────────────────────

const str = (v: unknown, max = 600) => (typeof v === 'string' ? clip(v.trim(), max) : '');

function normalise(raw: any, questions: QuestionFact[], fallback: ReturnType<typeof basicAnalysis>) {
  const byN = new Map(questions.map((q) => [q.n, q]));
  const mistakes = (Array.isArray(raw?.mistakes) ? raw.mistakes : [])
    .map((m: any) => {
      const n = Number(String(m?.question ?? '').replace(/\D/g, ''));
      const q = byN.get(n);
      if (!q || q.isCorrect) return null;
      return {
        question: n,
        questionId: q.id,
        concept: str(m.concept, 80) || clip(q.question, 60),
        whyWrong: str(m.whyWrong),
        explanation: str(m.explanation, 800),
        example: str(m.example) || undefined,
      };
    })
    .filter(Boolean) as TestAnalysis['mistakes'];

  const pairs = (v: unknown, a: string, b: string) =>
    (Array.isArray(v) ? v : [])
      .map((x: any) => ({ [a]: str(x?.[a], 300), [b]: str(x?.[b]) }))
      .filter((x: any) => x[a] && x[b]);

  return {
    headline: str(raw?.headline, 240) || fallback.headline,
    summary: str(raw?.summary, 700) || fallback.summary,
    patterns: pairs(raw?.patterns, 'title', 'detail').slice(0, 3) as TestAnalysis['patterns'],
    strengths: (Array.isArray(raw?.strengths) ? raw.strengths : []).map((s: unknown) => str(s, 300)).filter(Boolean).slice(0, 3),
    // Keep the plain entry for any wrong question the AI skipped
    mistakes: [
      ...mistakes,
      ...fallback.mistakes.filter((f) => !mistakes.some((m) => m.question === f.question)),
    ].sort((a, b) => a.question - b.question),
    nextSteps: (pairs(raw?.nextSteps, 'action', 'why').slice(0, 4) as TestAnalysis['nextSteps']).length
      ? (pairs(raw?.nextSteps, 'action', 'why').slice(0, 4) as TestAnalysis['nextSteps'])
      : fallback.nextSteps,
  };
}

// ─── Entry point ──────────────────────────────────────────────────────────────

const inFlight = new Map<string, Promise<TestAnalysis | null>>();

/** Generate (or join the generation of) the analysis for a test and store it. */
export function analyseTest(testId: string, userId: string): Promise<TestAnalysis | null> {
  const running = inFlight.get(testId);
  if (running) return running;
  const job = run(testId, userId).finally(() => inFlight.delete(testId));
  inFlight.set(testId, job);
  return job;
}

/** Build the analysis of a test without saving it. */
export async function buildAnalysis(testId: string, userId: string): Promise<{ analysis: TestAnalysis; resultId: string } | null> {
  const d = await load(testId, userId);
  if (!d) return null;
  const ctx: Context = {
    isExam: !!d.test.is_exam,
    courseTitle: d.course?.title ?? 'this course',
    moduleTitle: d.module?.title ?? null,
    learnerContext: d.course?.user_context ?? null,
    learningGoal: d.profile?.learning_goal && d.profile.learning_goal !== 'other' ? d.profile.learning_goal : null,
    difficulty: d.test.difficulty ?? null,
  };
  const { facts, questions } = buildFacts(d);
  const fallback = basicAnalysis(ctx, facts, questions);

  let body = fallback;
  let source: TestAnalysis['source'] = 'basic';
  try {
    body = normalise(await aiService.completeJson(buildPrompt(ctx, facts, questions)), questions, fallback);
    source = 'ai';
  } catch (err) {
    log.warn(`AI analysis failed for test ${testId.slice(0, 8)}, using the plain one: ${err instanceof Error ? err.message : err}`);
  }

  return { analysis: { version: 2, source, generatedAt: new Date().toISOString(), ...body, facts }, resultId: d.result.id };
}

async function run(testId: string, userId: string): Promise<TestAnalysis | null> {
  const started = Date.now();
  const { data: row } = await supabase.from('test_results').select('id').eq('test_id', testId).eq('user_id', userId).maybeSingle();
  if (!row) return null;
  await supabase.from('test_results').update({ insights_status: 'pending' }).eq('id', row.id);

  const built = await buildAnalysis(testId, userId);
  if (!built) {
    await supabase.from('test_results').update({ insights_status: 'failed' }).eq('id', row.id);
    return null;
  }
  const { analysis } = built;
  const source = analysis.source;
  const { error } = await supabase
    .from('test_results')
    .update({
      insights: analysis,
      insights_status: 'ready',
      // Older columns, still read by the results list
      insights_requested: true,
      insights_generated_at: analysis.generatedAt,
      insights_text: analysis.headline,
      weak_areas: JSON.stringify(analysis.mistakes.map((m) => m.concept)),
      strong_areas: JSON.stringify(analysis.strengths),
      recommendations: analysis.nextSteps.map((s) => s.action).join('\n'),
    })
    .eq('id', row.id);
  if (error) {
    log.error(`Could not save the analysis for test ${testId.slice(0, 8)}: ${error.message}`);
    await supabase.from('test_results').update({ insights_status: 'failed' }).eq('id', row.id);
    return null;
  }
  log.info(`Analysis ready for test ${testId.slice(0, 8)} (${source}, ${Date.now() - started} ms)`);
  return analysis;
}
