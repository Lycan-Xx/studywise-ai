import { useEffect, useMemo, useState } from 'react';
import { Link, useLocation } from 'wouter';
import { BarChart3, ChevronDown } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { ApiService } from '@/services/apiService';
import { percent, scoreBarTone, scoreTone, timeAgo } from '@/lib/format';

interface CourseResult {
  course_id: string;
  course_title: string;
  total_modules: number;
  modules_tested: number;
  overall_average_score: number;
  total_tests_taken: number;
  last_studied_at: string;
}

interface ModuleResult {
  module_id: string;
  module_title: string;
  module_order: number | null;
  total_attempts: number;
  average_score: number;
  best_score: number;
  last_attempt_at: string | null;
}

type ModuleState =
  | { status: 'loading' }
  | { status: 'error' }
  | { status: 'loaded'; modules: ModuleResult[] };

const num = (v: unknown) => Number(v) || 0;

export default function Results() {
  const [, setLocation] = useLocation();
  const [courses, setCourses] = useState<CourseResult[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [moduleState, setModuleState] = useState<Record<string, ModuleState>>({});

  const load = async () => {
    setLoading(true);
    setLoadError(false);
    try {
      const data = await ApiService.getCoursePerformance();
      const rows: CourseResult[] = (Array.isArray(data) ? data : []).map((c: any) => ({
        ...c,
        total_modules: num(c.total_modules),
        modules_tested: num(c.modules_tested),
        overall_average_score: num(c.overall_average_score),
        total_tests_taken: num(c.total_tests_taken),
      }));
      // Studied courses first (most recent first), then courses not started yet
      rows.sort((a, b) => {
        if (!!a.total_tests_taken !== !!b.total_tests_taken) return a.total_tests_taken ? -1 : 1;
        return new Date(b.last_studied_at).getTime() - new Date(a.last_studied_at).getTime();
      });
      setCourses(rows);
    } catch {
      setLoadError(true);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, []);

  const loadModules = async (courseId: string) => {
    setModuleState((s) => ({ ...s, [courseId]: { status: 'loading' } }));
    try {
      const data = await ApiService.getModulePerformance(courseId);
      const modules: ModuleResult[] = (Array.isArray(data) ? data : []).map((m: any) => ({
        ...m,
        total_attempts: num(m.total_attempts),
        average_score: num(m.average_score),
        best_score: num(m.best_score),
      }));
      setModuleState((s) => ({ ...s, [courseId]: { status: 'loaded', modules } }));
    } catch {
      setModuleState((s) => ({ ...s, [courseId]: { status: 'error' } }));
    }
  };

  const toggle = (courseId: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(courseId)) {
        next.delete(courseId);
      } else {
        next.add(courseId);
        const state = moduleState[courseId];
        if (!state || state.status === 'error') loadModules(courseId);
      }
      return next;
    });
  };

  const summary = useMemo(() => {
    const tests = courses.reduce((n, c) => n + c.total_tests_taken, 0);
    // Weight each course's average by how many tests it contributed
    const weighted = courses.reduce((n, c) => n + c.overall_average_score * c.total_tests_taken, 0);
    return {
      tests,
      average: tests ? weighted / tests : 0,
      modulesTested: courses.reduce((n, c) => n + c.modules_tested, 0),
      modulesTotal: courses.reduce((n, c) => n + c.total_modules, 0),
    };
  }, [courses]);

  if (loading) return <ResultsSkeleton />;

  if (loadError) {
    return (
      <PageShell>
        <div className="rounded-xl border border-studywise-gray-200 bg-white py-16 text-center">
          <p className="text-studywise-gray-700">Could not load your results.</p>
          <Button variant="outline" onClick={load} className="mt-4">Try again</Button>
        </div>
      </PageShell>
    );
  }

  if (summary.tests === 0) {
    const hasCourses = courses.length > 0;
    return (
      <PageShell>
        <div className="rounded-xl border border-dashed border-studywise-gray-300 bg-white py-16 text-center">
          <BarChart3 className="mx-auto h-10 w-10 text-studywise-gray-300" aria-hidden="true" />
          <h2 className="mt-4 font-medium text-studywise-gray-900">No scores yet</h2>
          <p className="mt-1 text-sm text-studywise-gray-500">
            {hasCourses ? 'Open a course and take a module test to see your progress here.' : 'Create a course, then test yourself on it.'}
          </p>
          <Button onClick={() => setLocation(hasCourses ? '/library' : '/dashboard')} className="mt-6">
            {hasCourses ? 'Go to library' : 'Create a course'}
          </Button>
        </div>
      </PageShell>
    );
  }

  return (
    <PageShell>
      <dl className="mb-8 grid grid-cols-3 gap-3">
        <Stat label="Tests taken" value={String(summary.tests)} />
        <Stat
          label="Average score"
          value={`${Math.round(summary.average)}%`}
          valueClass={scoreTone(summary.average)}
        />
        <Stat label="Modules tested" value={`${summary.modulesTested}/${summary.modulesTotal}`} />
      </dl>

      <ul className="space-y-3">
        {courses.map((course) => {
          const isOpen = expanded.has(course.course_id);
          const started = course.total_tests_taken > 0;
          const state = moduleState[course.course_id];
          const panelId = `modules-${course.course_id}`;

          return (
            <li key={course.course_id} className="overflow-hidden rounded-xl border border-studywise-gray-200 bg-white">
              <button
                onClick={() => toggle(course.course_id)}
                aria-expanded={isOpen}
                aria-controls={panelId}
                className="flex w-full items-center gap-4 px-5 py-4 text-left transition-colors hover:bg-studywise-gray-50 focus:outline-none focus-visible:bg-studywise-gray-50"
              >
                <div className="min-w-0 flex-1">
                  <h3 className="truncate font-medium text-studywise-gray-900">{course.course_title}</h3>
                  <p className="mt-0.5 text-sm text-studywise-gray-500">
                    {course.modules_tested}/{course.total_modules} modules tested
                    {started && ` · ${course.total_tests_taken} ${course.total_tests_taken === 1 ? 'test' : 'tests'} · ${timeAgo(course.last_studied_at)}`}
                  </p>
                  <div className="mt-2 h-1 w-full max-w-xs rounded-full bg-studywise-gray-100" aria-hidden="true">
                    <div
                      className="h-1 rounded-full bg-primary"
                      style={{ width: `${percent(course.modules_tested, course.total_modules)}%` }}
                    />
                  </div>
                </div>
                <div className="text-right">
                  {started ? (
                    <span className={`text-2xl font-semibold ${scoreTone(course.overall_average_score)}`}>
                      {Math.round(course.overall_average_score)}%
                    </span>
                  ) : (
                    <span className="text-sm text-studywise-gray-400">Not started</span>
                  )}
                </div>
                <ChevronDown
                  className={`h-5 w-5 flex-shrink-0 text-studywise-gray-400 transition-transform ${isOpen ? 'rotate-180' : ''}`}
                  aria-hidden="true"
                />
              </button>

              {isOpen && (
                <div id={panelId} className="border-t border-studywise-gray-100">
                  {!state || state.status === 'loading' ? (
                    <div className="space-y-3 px-5 py-4" aria-busy="true">
                      {[0, 1, 2].map((i) => (
                        <div key={i} className="flex items-center justify-between">
                          <Skeleton className="h-4 w-1/2" />
                          <Skeleton className="h-4 w-10" />
                        </div>
                      ))}
                    </div>
                  ) : state.status === 'error' ? (
                    <p className="px-5 py-4 text-sm text-studywise-gray-500">
                      Could not load modules.{' '}
                      <button onClick={() => loadModules(course.course_id)} className="text-primary underline underline-offset-2">
                        Try again
                      </button>
                    </p>
                  ) : state.modules.length === 0 ? (
                    <p className="px-5 py-4 text-sm text-studywise-gray-500">This course has no modules.</p>
                  ) : (
                    <ul className="divide-y divide-studywise-gray-100">
                      {state.modules.map((m, i) => {
                        const tested = m.total_attempts > 0;
                        const testHref = `/courses/${course.course_id}/modules/${m.module_id}/test`;
                        return (
                          <li key={m.module_id} className="flex items-center gap-4 px-5 py-3">
                            <span className="w-5 text-xs font-medium text-studywise-gray-400">{m.module_order ?? i + 1}</span>
                            <div className="min-w-0 flex-1">
                              <p className="truncate text-sm text-studywise-gray-900">{m.module_title}</p>
                              <p className="text-xs text-studywise-gray-500">
                                {tested
                                  ? `${m.total_attempts} ${m.total_attempts === 1 ? 'attempt' : 'attempts'} · best ${Math.round(m.best_score)}% · ${timeAgo(m.last_attempt_at)}`
                                  : 'Not tested yet'}
                              </p>
                            </div>
                            {tested && (
                              <div className="hidden w-24 sm:block" aria-hidden="true">
                                <div className="h-1.5 rounded-full bg-studywise-gray-100">
                                  <div
                                    className={`h-1.5 rounded-full ${scoreBarTone(m.average_score)}`}
                                    style={{ width: `${Math.min(100, m.average_score)}%` }}
                                  />
                                </div>
                              </div>
                            )}
                            <span className={`w-12 text-right text-sm font-semibold ${tested ? scoreTone(m.average_score) : 'text-studywise-gray-300'}`}>
                              {tested ? `${Math.round(m.average_score)}%` : '—'}
                            </span>
                            <Link href={testHref} className="w-16 text-right text-sm text-primary hover:underline underline-offset-2">
                              {tested ? 'Retake' : 'Take test'}
                            </Link>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </PageShell>
  );
}

function PageShell({ children }: { children: React.ReactNode }) {
  return (
    <div className="mx-auto max-w-3xl">
      <header className="mb-6">
        <h1 className="text-2xl font-semibold text-studywise-gray-900">Scores</h1>
        <p className="mt-1 text-sm text-studywise-gray-500">How you're doing across your courses.</p>
      </header>
      {children}
    </div>
  );
}

function Stat({ label, value, valueClass = 'text-studywise-gray-900' }: { label: string; value: string; valueClass?: string }) {
  return (
    <div className="rounded-xl border border-studywise-gray-200 bg-white p-4">
      <dt className="text-xs text-studywise-gray-500">{label}</dt>
      <dd className={`mt-1 text-xl font-semibold sm:text-2xl ${valueClass}`}>{value}</dd>
    </div>
  );
}

function ResultsSkeleton() {
  return (
    <PageShell>
      <div className="mb-8 grid grid-cols-3 gap-3" aria-busy="true" aria-label="Loading results">
        {[0, 1, 2].map((i) => (
          <div key={i} className="rounded-xl border border-studywise-gray-200 bg-white p-4">
            <Skeleton className="h-3 w-16" />
            <Skeleton className="mt-2 h-7 w-12" />
          </div>
        ))}
      </div>
      <div className="space-y-3">
        {[0, 1, 2].map((i) => (
          <div key={i} className="flex items-center gap-4 rounded-xl border border-studywise-gray-200 bg-white px-5 py-4">
            <div className="flex-1">
              <Skeleton className="h-4 w-1/2" />
              <Skeleton className="mt-2 h-3 w-1/3" />
              <Skeleton className="mt-3 h-1 w-full max-w-xs" />
            </div>
            <Skeleton className="h-7 w-12" />
          </div>
        ))}
      </div>
    </PageShell>
  );
}
