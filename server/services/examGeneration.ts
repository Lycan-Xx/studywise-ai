import { aiService, type ExamPattern, type GeneratedQuestion } from './AIService.js';
import { batches, groupContent, share } from './examPlan.js';
import { moduleWeights } from './topicWeights.js';
import type { questionSettings } from './questionSettings.js';

const PARALLEL = 4;

interface ExamRequest {
  total: number;
  courseId: string;
  modules: Array<{ id: string; title: string; content: string }>;
  pattern: ExamPattern | null;
  settings: Awaited<ReturnType<typeof questionSettings>>;
  subject: string;
  instructions: string | null;
}

/** May return fewer than `total` when a call fails or repeats itself */
export async function generateExamQuestions(req: ExamRequest): Promise<GeneratedQuestion[]> {
  const { total, modules, pattern, settings, instructions } = req;

  // One "job" per slice of material; its batches run one after another so
  // each can avoid the questions already written for that material
  let jobs: Array<{ content: string; subject: string; count: number }>;
  const weighted = pattern ? await moduleWeights(req.courseId, pattern, modules) : null;
  if (pattern && weighted) {
    // The paper's topics decide how many questions each module gets
    const counts = share(total, weighted.weights);
    jobs = modules.map((m, i) => ({ content: `## ${m.title}\n${m.content}`, subject: m.title, count: counts[i] }));
  } else if (pattern) {
    const groups = groupContent(modules);
    const counts = share(total, groups.map((g) => g.length));
    jobs = groups.map((content, i) => ({ content, subject: req.subject, count: counts[i] }));
  } else {
    // Shuffled so that with fewer questions than modules, any module can be picked
    const order = [...modules].sort(() => Math.random() - 0.5);
    const counts = share(total, order.map(() => 1));
    jobs = order.map((m, i) => ({ content: m.content, subject: m.title, count: counts[i] }));
  }
  jobs = jobs.filter((j) => j.count > 0);

  const patternTypes = pattern ? Array.from(new Set(pattern.sections.map((s) => s.questionType))) : [];
  const questionTypes = patternTypes.length ? patternTypes : settings.types;

  const results: GeneratedQuestion[] = [];
  let next = 0;
  const worker = async () => {
    while (next < jobs.length) {
      const job = jobs[next++];
      const written: string[] = [];
      for (const size of batches(job.count)) {
        try {
          // The paper's section counts, scaled to the size of this call
          let sized = pattern;
          if (pattern) {
            const counts = share(size, pattern.sections.map((s) => s.count));
            const sections = pattern.sections.map((s, i) => ({ ...s, count: counts[i] })).filter((s) => s.count > 0);
            sized = { ...pattern, sections, totalQuestions: size };
          }
          const res = await aiService.generateQuestions({
            content: job.content,
            subject: job.subject,
            difficulty: settings.difficulty,
            questionCount: size,
            questionTypes,
            instructions,
            pattern: sized,
            patternMode: 'structure',
            avoidQuestions: written,
          });
          const fresh = res.questions.slice(0, size);
          results.push(...fresh);
          written.push(...fresh.map((q) => q.question));
        } catch (err) {
          console.warn(`⚠️  Exam questions for "${job.subject}" failed:`, err);
        }
      }
    }
  };
  await Promise.all(Array.from({ length: PARALLEL }, worker));

  const seen = new Set<string>();
  return results
    .filter((q) => {
      const key = q.question.toLowerCase().replace(/\s+/g, ' ').trim();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .sort(() => Math.random() - 0.5);
}
