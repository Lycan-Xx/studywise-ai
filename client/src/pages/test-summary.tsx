import { MathText } from '@/components/MathText';
import { useCallback, useEffect, useState } from 'react';
import { useParams, useLocation } from 'wouter';
import { Button } from '../components/ui/button';
import {
  ArrowLeft,
  RotateCcw,
  Sparkles,
  CheckCircle2,
  XCircle,
  Loader2,
  TrendingUp,
  TrendingDown,
  Flag,
  Clock,
  Lightbulb,
  Target,
  BookOpen,
} from 'lucide-react';
import { ApiService } from '../services/apiService';
import { useLiveUpdates } from '@/lib/realtime';

// ─── Types ────────────────────────────────────────────────────────────────────

interface Analysis {
  version: 2;
  source: 'ai' | 'basic';
  headline: string;
  summary: string;
  patterns: Array<{ title: string; detail: string }>;
  strengths: string[];
  mistakes: Array<{ question: number; questionId: string; concept: string; whyWrong: string; explanation: string; example?: string }>;
  nextSteps: Array<{ action: string; why: string }>;
  facts: {
    score: number;
    total: number;
    correct: number;
    unanswered: number[];
    timing: { available: boolean; medianSeconds: number | null; quickWrong: number[]; slowWrong: number[] };
    flagged: { questions: number[]; wrong: number[] };
    history: { previousScores: number[]; change: number | null };
  };
}

interface TestResult {
  id: string;
  test_id: string;
  module_id: string;
  total_questions: number;
  correct_answers: number;
  score_percentage: number;
  total_time_seconds: number;
  insights_requested: boolean;
  insights_status?: 'pending' | 'ready' | 'failed' | null;
  insights?: Analysis | null;
  insights_text?: string;
  weak_areas?: string[];
  strong_areas?: string[];
  recommendations?: string;
}

interface Question {
  id: string;
  question_text: string;
  question_type: string;
  options?: string[];
  correct_answer: string;
  explanation?: string;
  source_text?: string;
}

interface UserAnswer {
  question_id: string;
  user_answer: string;
  is_correct: boolean;
  time_spent_seconds?: number | null;
  flagged?: boolean;
}

/**
 * How long to wait for the analysis that starts on submit, and how often to
 * check: a live update normally says when it's ready, so with live updates the
 * check is only a safety net.
 */
const WAIT_MS = 90_000;
const CHECK_MS = 2500;
const LIVE_CHECK_MS = 15_000;

const formatTime = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.round(seconds % 60)).padStart(2, '0')}`;

// ─── Page ─────────────────────────────────────────────────────────────────────

export default function TestSummary() {
  const { testId } = useParams<{ testId: string }>();
  const [, setLocation] = useLocation();

  const [result, setResult] = useState<TestResult | null>(null);
  const [questions, setQuestions] = useState<Question[]>([]);
  const [userAnswers, setUserAnswers] = useState<UserAnswer[]>([]);
  const [moduleStats, setModuleStats] = useState<any>(null);
  const [courseStats, setCourseStats] = useState<any>(null);
  const [testInfo, setTestInfo] = useState<{ course_id: string | null; module_id: string | null; is_exam: boolean } | null>(null);
  const [requestingInsights, setRequestingInsights] = useState(false);
  const [analysisSlow, setAnalysisSlow] = useState(false);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    loadTestSummary();
  }, [testId]);

  // The result and its questions are needed to render; load everything in parallel
  const loadTestSummary = async () => {
    setLoading(true);
    const [resultData, questionsData, answersData, statsData] = await Promise.allSettled([
      ApiService.getTestResult(testId!),
      ApiService.getTestQuestions(testId!),
      ApiService.getTestAnswers(testId!),
      ApiService.getTestStats(testId!),
    ]);
    if (resultData.status === 'fulfilled') setResult(resultData.value);
    else console.error('Failed to load test result:', resultData.reason);
    if (questionsData.status === 'fulfilled') setQuestions(questionsData.value);
    if (answersData.status === 'fulfilled') setUserAnswers(answersData.value);
    if (statsData.status === 'fulfilled') {
      setModuleStats(statsData.value.module);
      setCourseStats(statsData.value.course);
      setTestInfo(statsData.value.test ?? null);
    }
    setLoading(false);
  };

  // The analysis starts on the server right after submitting: wait for it
  const analysisPending = result?.insights_status === 'pending';

  const checkResult = useCallback(async () => {
    try {
      const fresh: TestResult = await ApiService.getTestResult(testId!);
      if (fresh.insights_status !== 'pending') setResult(fresh);
    } catch {
      // keep waiting; a dropped request is not a failure
    }
  }, [testId]);

  const live = useLiveUpdates(analysisPending, (e) => {
    if (e.type === 'analysis_ready' && e.testId === testId) void checkResult();
    // (Re)connected: it may have finished while not listening
    if (e.type === 'connected') void checkResult();
  });

  useEffect(() => {
    if (!analysisPending) return;
    setAnalysisSlow(false);
    const timer = setInterval(checkResult, live ? LIVE_CHECK_MS : CHECK_MS);
    const giveUp = setTimeout(() => {
      clearInterval(timer);
      setAnalysisSlow(true);
    }, WAIT_MS);
    return () => {
      clearInterval(timer);
      clearTimeout(giveUp);
    };
  }, [analysisPending, live, checkResult]);

  const handleRequestInsights = async () => {
    setRequestingInsights(true);
    setAnalysisSlow(false);
    try {
      const data = await ApiService.requestAIAnalysis(testId!);
      setResult((prev) => (prev ? { ...prev, ...data } : null));
    } catch (error) {
      console.error('Failed to request insights:', error);
    }
    setRequestingInsights(false);
  };

  const courseId: string | null = testInfo?.course_id ?? courseStats?.course_id ?? null;
  const moduleId: string | null = testInfo?.module_id ?? result?.module_id ?? null;

  const handleRetakeTest = () => {
    if (!courseId) return;
    if (testInfo?.is_exam || !moduleId) {
      setLocation(`/courses/${courseId}/exam`);
    } else {
      setLocation(`/courses/${courseId}/modules/${moduleId}/test`);
    }
  };

  const handleBackToCourse = () => {
    if (!courseId) {
      setLocation('/results');
    } else if (moduleId && !testInfo?.is_exam) {
      setLocation(`/courses/${courseId}?module=${moduleId}`);
    } else {
      setLocation(`/courses/${courseId}`);
    }
  };

  if (loading) {
    return (
      <div className="flex min-h-[60vh] items-center justify-center">
        <div className="flex items-center gap-2 text-studywise-gray-600">
          <Loader2 className="w-5 h-5 animate-spin" aria-hidden="true" />
          Loading your results…
        </div>
      </div>
    );
  }

  if (!result) {
    return (
      <div className="flex min-h-[60vh] items-center justify-center">
        <p className="text-studywise-gray-600">Test result not found</p>
      </div>
    );
  }

  const analysis = result.insights?.version === 2 ? result.insights : null;
  const answerFor = (id: string) => userAnswers.find((a) => a.question_id === id);

  return (
    <div className="mx-auto max-w-4xl">
      <div>
        {/* Header */}
        <div className="mb-6 rounded-xl border border-studywise-gray-200 bg-white p-4 sm:p-6">
          <h1 className="mb-4 text-2xl font-semibold text-studywise-gray-900 sm:mb-6">Test complete</h1>

          <div className="mb-6 grid grid-cols-[repeat(auto-fit,minmax(6.5rem,1fr))] gap-2 sm:gap-4">
            <div className="rounded-lg bg-primary/5 p-3 text-center sm:p-4">
              <p className="mb-1 text-xs text-studywise-gray-600 sm:text-sm">Your score</p>
              <p className="text-2xl font-bold text-primary sm:text-4xl">{Math.round(result.score_percentage)}%</p>
              <p className="mt-1 text-xs text-studywise-gray-600 sm:text-sm">
                {result.correct_answers}/{result.total_questions} correct
              </p>
            </div>

            {moduleStats && (
              <div className="rounded-lg bg-studywise-gray-50 p-3 text-center sm:p-4">
                <p className="mb-1 text-xs text-studywise-gray-600 sm:text-sm">Module average</p>
                <p className="text-2xl font-bold text-studywise-gray-900 sm:text-3xl">{Math.round(Number(moduleStats.average_score))}%</p>
                <p className="mt-1 text-xs text-studywise-gray-600 sm:text-sm">{moduleStats.total_attempts} attempts</p>
              </div>
            )}

            <div className="rounded-lg bg-studywise-gray-50 p-3 text-center sm:p-4">
              <p className="mb-1 text-xs text-studywise-gray-600 sm:text-sm">Time spent</p>
              <p className="text-2xl font-bold text-studywise-gray-900 sm:text-3xl">{formatTime(result.total_time_seconds)}</p>
              <p className="mt-1 text-xs text-studywise-gray-600 sm:text-sm">mm:ss</p>
            </div>

            {courseStats && (
              <div className="rounded-lg bg-studywise-gray-50 p-3 text-center sm:p-4">
                <p className="mb-1 text-xs text-studywise-gray-600 sm:text-sm">Course average</p>
                <p className="text-2xl font-bold text-studywise-gray-900 sm:text-3xl">{Math.round(Number(courseStats.overall_average_score))}%</p>
                <p className="mt-1 text-xs text-studywise-gray-600 sm:text-sm">All modules</p>
              </div>
            )}
          </div>

          <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:gap-3">
            <Button onClick={handleBackToCourse} variant="outline" className="gap-2">
              <ArrowLeft className="w-4 h-4" />
              Back to course
            </Button>
            <Button onClick={handleRetakeTest} disabled={!courseId} variant="outline" className="gap-2">
              <RotateCcw className="w-4 h-4" />
              Retake test
            </Button>
          </div>
        </div>

        {/* AI analysis */}
        {analysis ? (
          <AnalysisPanel analysis={analysis} />
        ) : analysisPending && !analysisSlow ? (
          <div className="mb-6 rounded-xl border border-studywise-gray-200 bg-white p-4 sm:p-6" aria-live="polite">
            <div className="flex items-center gap-3">
              <Loader2 className="w-5 h-5 animate-spin text-primary" aria-hidden="true" />
              <div>
                <p className="font-medium text-studywise-gray-900">Analysing your answers…</p>
                <p className="text-sm text-studywise-gray-600">
                  Looking at what you missed, how long each question took and how you did before. Usually under 20 seconds.
                </p>
              </div>
            </div>
          </div>
        ) : result.insights_text && !analysisSlow && result.insights_status !== 'failed' ? (
          <LegacyAnalysis result={result} />
        ) : (
          <div className="mb-6 rounded-xl border border-studywise-gray-200 bg-white p-4 sm:p-6 sm:flex sm:items-center sm:justify-between sm:gap-6">
            <div>
              <h2 className="font-semibold text-studywise-gray-900 flex items-center gap-2">
                <Sparkles className="w-5 h-5 text-primary" aria-hidden="true" />
                Personal analysis
              </h2>
              <p className="mt-1 text-sm text-studywise-gray-600">
                {analysisSlow || result.insights_status === 'failed'
                  ? 'The analysis did not finish. Try again.'
                  : 'See what your mistakes have in common and exactly what to revisit.'}
              </p>
            </div>
            <Button onClick={handleRequestInsights} disabled={requestingInsights} className="mt-4 gap-2 sm:mt-0">
              {requestingInsights ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> : <Sparkles className="w-4 h-4" aria-hidden="true" />}
              {requestingInsights ? 'Analysing…' : 'Analyse my answers'}
            </Button>
          </div>
        )}

        {/* Question review */}
        <div className="rounded-xl border border-studywise-gray-200 bg-white p-4 sm:p-6">
          <h2 className="mb-4 text-lg font-semibold text-studywise-gray-900 sm:mb-6 sm:text-xl">Question review</h2>

          <div className="space-y-6">
            {questions.map((question, index) => {
              const userAnswer = answerFor(question.id);
              const isCorrect = userAnswer?.is_correct ?? false;
              const answered = !!userAnswer?.user_answer?.trim();

              // T/F questions may have no stored options; the backend type is 'true_false'
              const isTrueFalse = question.question_type === 'true-false' || question.question_type === 'true_false';
              const displayOptions = isTrueFalse
                ? question.options?.length
                  ? question.options
                  : ['True', 'False']
                : question.options || [];

              return (
                <div
                  key={question.id}
                  id={`q-${index + 1}`}
                  className={`scroll-mt-6 border-l-4 pl-4 ${isCorrect ? 'border-green-500' : 'border-red-500'}`}
                >
                  <div className="flex items-start gap-3 mb-3">
                    {isCorrect ? (
                      <CheckCircle2 className="w-5 h-5 text-green-600 flex-shrink-0 mt-0.5" aria-label="Correct" />
                    ) : (
                      <XCircle className="w-5 h-5 text-red-600 flex-shrink-0 mt-0.5" aria-label="Wrong" />
                    )}
                    <div className="flex-1 min-w-0">
                      <p className="font-medium text-studywise-gray-900 mb-1">
                        {index + 1}. <MathText>{question.question_text}</MathText>
                      </p>
                      <QuestionMeta answer={userAnswer} />

                      <div className="space-y-2 my-3">
                        {displayOptions.map((option, optIndex) => {
                          const normalizedUserAnswer = String(userAnswer?.user_answer ?? '').trim().toLowerCase();
                          const normalizedCorrectAnswer = String(question.correct_answer ?? '').trim().toLowerCase();
                          const normalizedOption = String(option).trim().toLowerCase();
                          const isUserAnswer = normalizedUserAnswer !== '' && normalizedUserAnswer === normalizedOption;
                          const isCorrectAnswer = normalizedCorrectAnswer !== '' && normalizedCorrectAnswer === normalizedOption;

                          return (
                            <div
                              key={optIndex}
                              className={`px-3 py-2 rounded text-sm ${
                                isCorrectAnswer && isUserAnswer
                                  ? 'bg-green-50 text-green-900 font-medium ring-1 ring-green-400'
                                  : isCorrectAnswer
                                    ? 'bg-green-50 text-green-900 font-medium'
                                    : isUserAnswer
                                      ? 'bg-red-50 text-red-900'
                                      : 'bg-studywise-gray-50 text-studywise-gray-700'
                              }`}
                            >
                              <MathText>{option}</MathText>
                              {isCorrectAnswer && ' ✓'}
                              {isUserAnswer && !isCorrectAnswer && ' ✗'}
                            </div>
                          );
                        })}
                      </div>

                      {!answered && <p className="text-xs text-studywise-gray-500 italic mb-3">No answer given</p>}

                      {question.explanation && (
                        <div className="bg-blue-50 border border-blue-200 rounded p-3 text-sm text-blue-900">
                          <p className="font-medium mb-1">Explanation</p>
                          <p><MathText>{question.explanation}</MathText></p>
                        </div>
                      )}

                      {!isCorrect && question.source_text && (
                        <div className="mt-3 rounded border border-studywise-gray-200 bg-studywise-gray-50 p-3 text-sm text-studywise-gray-700">
                          <p className="font-medium mb-1 flex items-center gap-1.5 text-studywise-gray-900">
                            <BookOpen className="w-4 h-4" aria-hidden="true" />
                            From your material
                          </p>
                          <p className="italic">“{question.source_text}”</p>
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}

// ─── Pieces ───────────────────────────────────────────────────────────────────

function QuestionMeta({ answer }: { answer?: UserAnswer }) {
  if (!answer) return null;
  const bits: JSX.Element[] = [];
  if (answer.flagged) {
    bits.push(
      <span key="f" className="inline-flex items-center gap-1">
        <Flag className="w-3 h-3" aria-hidden="true" /> flagged
      </span>
    );
  }
  if (typeof answer.time_spent_seconds === 'number' && answer.time_spent_seconds > 0) {
    bits.push(
      <span key="t" className="inline-flex items-center gap-1">
        <Clock className="w-3 h-3" aria-hidden="true" /> {formatTime(answer.time_spent_seconds)}
      </span>
    );
  }
  return bits.length ? <p className="flex gap-3 text-xs text-studywise-gray-500">{bits}</p> : null;
}

const qLink = (n: number) => (
  <a key={n} href={`#q-${n}`} className="font-medium text-primary underline underline-offset-2 hover:text-primary/80">
    Q{n}
  </a>
);

/** Turn "Q3" mentions in AI text into links to the question below */
function withQuestionLinks(text: string) {
  return text.split(/(\bQ\d{1,2}\b)/g).map((part, i) => (/^Q\d{1,2}$/.test(part) ? <span key={i}>{qLink(Number(part.slice(1)))}</span> : part));
}

function AnalysisPanel({ analysis }: { analysis: Analysis }) {
  const { facts } = analysis;
  const change = facts.history.change;

  const chips: Array<{ icon: JSX.Element; text: string; tone: string }> = [];
  if (change !== null) {
    chips.push({
      icon: change >= 0 ? <TrendingUp className="w-4 h-4" aria-hidden="true" /> : <TrendingDown className="w-4 h-4" aria-hidden="true" />,
      text: change === 0 ? 'Same as last attempt' : `${change > 0 ? '+' : ''}${change} points since last attempt`,
      tone: change > 0 ? 'bg-green-50 text-green-800' : change < 0 ? 'bg-red-50 text-red-800' : 'bg-studywise-gray-100 text-studywise-gray-700',
    });
  }
  if (facts.flagged.questions.length) {
    const right = facts.flagged.questions.length - facts.flagged.wrong.length;
    chips.push({
      icon: <Flag className="w-4 h-4" aria-hidden="true" />,
      text: `${right} of ${facts.flagged.questions.length} flagged questions right`,
      tone: 'bg-amber-50 text-amber-800',
    });
  }
  if (facts.timing.available && facts.timing.medianSeconds) {
    chips.push({
      icon: <Clock className="w-4 h-4" aria-hidden="true" />,
      text: `About ${facts.timing.medianSeconds}s per question`,
      tone: 'bg-studywise-gray-100 text-studywise-gray-700',
    });
  }

  return (
    <div className="mb-6 space-y-6 rounded-xl border border-studywise-gray-200 bg-white p-4 sm:p-6">
      <div>
        <h2 className="text-sm font-semibold uppercase tracking-wide text-primary flex items-center gap-2 mb-2">
          <Sparkles className="w-4 h-4" aria-hidden="true" />
          Your analysis
        </h2>
        <p className="text-lg font-semibold leading-snug text-studywise-gray-900 sm:text-xl">{withQuestionLinks(analysis.headline)}</p>
        {analysis.summary && <p className="mt-2 text-studywise-gray-700 leading-relaxed">{withQuestionLinks(analysis.summary)}</p>}
        {chips.length > 0 && (
          <div className="mt-4 flex flex-wrap gap-2">
            {chips.map((c, i) => (
              <span key={i} className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-sm ${c.tone}`}>
                {c.icon}
                {c.text}
              </span>
            ))}
          </div>
        )}
      </div>

      {analysis.patterns.length > 0 && (
        <section>
          <h3 className="font-semibold text-studywise-gray-900 mb-2">Patterns in your answers</h3>
          <ul className="space-y-2">
            {analysis.patterns.map((p, i) => (
              <li key={i} className="rounded-md bg-amber-50/60 border border-amber-100 p-3 text-sm">
                <p className="font-medium text-studywise-gray-900">{p.title}</p>
                <p className="text-studywise-gray-700 mt-0.5">{withQuestionLinks(p.detail)}</p>
              </li>
            ))}
          </ul>
        </section>
      )}

      {analysis.mistakes.length > 0 && (
        <section>
          <h3 className="font-semibold text-studywise-gray-900 mb-2">What you missed and why</h3>
          <div className="space-y-3">
            {analysis.mistakes.map((m) => (
              <div key={m.question} className="rounded-md border border-studywise-gray-200 p-4 text-sm">
                <p className="font-medium text-studywise-gray-900">
                  {qLink(m.question)} · {m.concept}
                </p>
                {m.whyWrong && <p className="mt-1.5 text-studywise-gray-700">{m.whyWrong}</p>}
                {m.explanation && (
                  <p className="mt-2 text-studywise-gray-800">
                    <span className="font-medium">The idea: </span>
                    <MathText>{m.explanation}</MathText>
                  </p>
                )}
                {m.example && (
                  <p className="mt-2 flex gap-2 text-studywise-gray-700">
                    <Lightbulb className="w-4 h-4 mt-0.5 flex-shrink-0 text-amber-500" aria-hidden="true" />
                    <span>{m.example}</span>
                  </p>
                )}
              </div>
            ))}
          </div>
        </section>
      )}

      {analysis.strengths.length > 0 && (
        <section>
          <h3 className="font-semibold text-studywise-gray-900 mb-2">What you know well</h3>
          <ul className="space-y-1.5 text-sm text-studywise-gray-700">
            {analysis.strengths.map((s, i) => (
              <li key={i} className="flex gap-2">
                <CheckCircle2 className="w-4 h-4 mt-0.5 flex-shrink-0 text-green-600" aria-hidden="true" />
                <span>{withQuestionLinks(s)}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {analysis.nextSteps.length > 0 && (
        <section>
          <h3 className="font-semibold text-studywise-gray-900 mb-2">What to do next</h3>
          <ol className="space-y-2 text-sm">
            {analysis.nextSteps.map((s, i) => (
              <li key={i} className="flex gap-3">
                <span className="flex h-6 w-6 flex-shrink-0 items-center justify-center rounded-full bg-primary/10 text-xs font-semibold text-primary">
                  {i + 1}
                </span>
                <div>
                  <p className="font-medium text-studywise-gray-900">{withQuestionLinks(s.action)}</p>
                  <p className="text-studywise-gray-600">{withQuestionLinks(s.why)}</p>
                </div>
              </li>
            ))}
          </ol>
        </section>
      )}

      {analysis.source === 'basic' && (
        <p className="flex items-center gap-1.5 text-xs text-studywise-gray-500">
          <Target className="w-3.5 h-3.5" aria-hidden="true" />
          AI was unavailable, so this is a basic analysis of your answers.
        </p>
      )}
    </div>
  );
}

/** Analyses generated before the personalised version */
function LegacyAnalysis({ result }: { result: TestResult }) {
  return (
    <div className="mb-6 rounded-xl border border-studywise-gray-200 bg-white p-4 sm:p-6">
      <h2 className="mb-4 flex items-center gap-2 text-lg font-semibold text-studywise-gray-900 sm:text-xl">
        <Sparkles className="w-5 h-5 text-primary" />
        AI analysis
      </h2>
      <p className="text-studywise-gray-700 mb-4">{result.insights_text}</p>
      {Array.isArray(result.weak_areas) && result.weak_areas.length > 0 && (
        <div className="mb-4">
          <h3 className="text-sm font-semibold text-studywise-gray-900 mb-2">Areas to focus on</h3>
          <ul className="list-disc list-inside space-y-1 text-studywise-gray-700">
            {result.weak_areas.map((area, i) => (
              <li key={i}>{area}</li>
            ))}
          </ul>
        </div>
      )}
      {Array.isArray(result.strong_areas) && result.strong_areas.length > 0 && (
        <div className="mb-4">
          <h3 className="text-sm font-semibold text-studywise-gray-900 mb-2">Your strengths</h3>
          <ul className="list-disc list-inside space-y-1 text-studywise-gray-700">
            {result.strong_areas.map((area, i) => (
              <li key={i}>{area}</li>
            ))}
          </ul>
        </div>
      )}
      {result.recommendations && (
        <div>
          <h3 className="text-sm font-semibold text-studywise-gray-900 mb-2">Recommendations</h3>
          <p className="text-studywise-gray-700 whitespace-pre-line">{result.recommendations}</p>
        </div>
      )}
    </div>
  );
}
