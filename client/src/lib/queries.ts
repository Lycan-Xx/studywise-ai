import { useQuery } from '@tanstack/react-query';
import { queryClient } from './queryClient';
import { ApiService } from '@/services/apiService';

/**
 * Cache keys for server data. Screens that ask for the same key share one
 * request and one cached copy (the library and the results page both use the
 * course performance, for example).
 */
export const queryKeys = {
  courses: ['courses'] as const,
  coursePerformance: ['course-performance'] as const,
  modulePerformance: (courseId: string) => ['module-performance', courseId] as const,
  /** A course with its modules (the full module text) */
  course: (courseId: string) => ['course', courseId] as const,
  courseSettings: (courseId: string) => ['course-settings', courseId] as const,
  usage: ['usage'] as const,
};

const asArray = <T = any>(data: unknown): T[] => (Array.isArray(data) ? data : []);

export function useCourses() {
  return useQuery({
    queryKey: queryKeys.courses,
    queryFn: async () => asArray(await ApiService.getUserCourses()),
  });
}

/** Per-course scores, one row per course */
export function useCoursePerformance() {
  return useQuery({
    queryKey: queryKeys.coursePerformance,
    queryFn: async () => asArray(await ApiService.getCoursePerformance()),
  });
}

/** Per-module scores for one course */
export function useModulePerformance(courseId: string | undefined) {
  return useQuery({
    queryKey: queryKeys.modulePerformance(courseId ?? ''),
    queryFn: async () => asArray(await ApiService.getModulePerformance(courseId!)),
    enabled: !!courseId,
  });
}

export type ModuleLength = 'short' | 'standard' | 'long';

export interface RebuildStatus {
  limit: number;
  leftToday: number;
  nextAt: string | null;
  running: boolean;
  last: {
    status: 'running' | 'done' | 'failed';
    module_length: ModuleLength;
    modules_before: number | null;
    modules_after: number | null;
    results_deleted: number | null;
    error: string | null;
    started_at: string;
    finished_at: string | null;
  } | null;
}

export interface CourseSource {
  /** Null before the sources migration */
  id: string | null;
  filename: string | null;
  file_type: string | null;
  /** 'past_paper' when the upload was a past question paper */
  kind?: string | null;
  added_at: string;
  characters: number | null;
  words: number | null;
  /** Modules built from this source */
  modules: number | null;
  /** Module test results that removing it would delete */
  results: number | null;
}

export interface CourseSettings {
  title: string;
  user_context: string;
  module_length: ModuleLength;
  /** Null until migration 20261221120000 is applied */
  questions: {
    question_type: 'mcq' | 'true_false' | 'mixed' | null;
    difficulty: 'easy' | 'medium' | 'hard' | null;
    questions_per_module: number | null;
    exam_question_count: number | null;
  } | null;
  paper_gaps?: string[] | null;
  question_defaults: { type: 'mcq' | 'true_false' | 'mixed'; difficulty: 'easy' | 'medium' | 'hard'; per_module: number };
  /** The instructions changed since the modules were built */
  instructions_changed: boolean;
  sources: CourseSource[];
  /** Sources can be added and removed (false until the database migration is applied) */
  sources_enabled?: boolean;
  max_sources?: number;
  /** Null until the database migration for rebuilding is applied */
  rebuild: RebuildStatus | null;
  /** Test results a rebuild would delete (null if unknown) */
  results_count: number | null;
  migration_needed: boolean;
}

/** The course settings panel's data (fetched only while the panel is open) */
export function useCourseSettings(courseId: string | undefined, enabled: boolean) {
  return useQuery<CourseSettings>({
    queryKey: queryKeys.courseSettings(courseId ?? ''),
    queryFn: () => ApiService.getCourseSettings(courseId!),
    enabled: !!courseId && enabled,
  });
}

export interface UsageTotals {
  requests: number;
  failed: number;
  costUsd: number;
  listCostUsd: number;
  inputTokens: number;
  outputTokens: number;
}

export interface MyUsage {
  totals: { today: UsageTotals; last30Days: UsageTotals; allTime: UsageTotals } | null;
  byFeature: Array<UsageTotals & { feature: string }>;
  lastUsedAt: string | null;
  unavailable?: boolean;
}

/** The signed-in user's AI usage and its cost */
export function useMyUsage() {
  return useQuery<MyUsage>({ queryKey: queryKeys.usage, queryFn: () => ApiService.getMyUsage() });
}

// ─── Refreshing after changes ───────────────────────────────────────────────
// Marking data as out of date refetches it at once if a screen shows it, and
// otherwise the next time a screen needs it.

/** A test was submitted: scores changed */
export function refreshAfterTest(courseId?: string | null) {
  void queryClient.invalidateQueries({ queryKey: queryKeys.usage }); // the analysis is an AI call
  void queryClient.invalidateQueries({ queryKey: queryKeys.coursePerformance });
  void queryClient.invalidateQueries({
    queryKey: courseId ? queryKeys.modulePerformance(courseId) : ['module-performance'],
  });
}

/** A course was created, or its modules rebuilt */
export function refreshCourse(courseId?: string) {
  void queryClient.invalidateQueries({ queryKey: queryKeys.usage });
  void queryClient.invalidateQueries({ queryKey: queryKeys.courses });
  void queryClient.invalidateQueries({ queryKey: queryKeys.coursePerformance });
  if (courseId) {
    // The old modules are gone: don't show them even briefly
    queryClient.removeQueries({ queryKey: queryKeys.course(courseId) });
    void queryClient.invalidateQueries({ queryKey: queryKeys.modulePerformance(courseId) });
    void queryClient.invalidateQueries({ queryKey: queryKeys.courseSettings(courseId) });
  }
}

/** A course's title or instructions changed: update every cached copy */
export function applyCourseChange(course: { id: string } & Record<string, any>) {
  queryClient.setQueryData<any[]>(queryKeys.courses, (old) => old?.map((c) => (c.id === course.id ? { ...c, ...course } : c)));
  queryClient.setQueryData<any>(queryKeys.course(course.id), (old: any) => (old ? { ...old, course: { ...old.course, ...course } } : old));
  // Course titles also appear in the scores
  void queryClient.invalidateQueries({ queryKey: queryKeys.coursePerformance });
  void queryClient.invalidateQueries({ queryKey: queryKeys.courseSettings(course.id) });
}

/** A course was deleted */
export function forgetCourse(courseId: string) {
  queryClient.setQueryData<any[]>(queryKeys.courses, (old) => old?.filter((c) => c.id !== courseId));
  queryClient.setQueryData<any[]>(queryKeys.coursePerformance, (old) => old?.filter((c) => c.course_id !== courseId));
  queryClient.removeQueries({ queryKey: queryKeys.course(courseId) });
  queryClient.removeQueries({ queryKey: queryKeys.modulePerformance(courseId) });
  void queryClient.invalidateQueries({ queryKey: queryKeys.coursePerformance });
}
