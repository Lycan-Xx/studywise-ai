import { useCallback, useMemo } from 'react';
import { forgetCourse, useCoursePerformance, useCourses } from '@/lib/queries';

export interface CourseWithProgress {
  id: string;
  title: string;
  source_filename: string;
  total_modules: number;
  used_fallback: boolean;
  parsing_status?: string;
  created_at: string;
  modules_tested: number;
  average_score: number;
  tests_taken: number;
  /** null until the user has taken at least one test */
  last_studied_at: string | null;
}

/**
 * The user's courses merged with their test progress, most recently studied first.
 * Shared by the dashboard ("Continue studying") and the library. Both read the
 * same cache, so moving between them shows the courses at once.
 */
export function useCoursesWithProgress() {
  const coursesQuery = useCourses();
  // Scores are a nice-to-have: the courses still show if they fail to load
  const perfQuery = useCoursePerformance();

  const courses = useMemo(() => {
    const perfById = new Map<string, any>((perfQuery.data ?? []).map((p: any) => [p.course_id, p]));
    const merged: CourseWithProgress[] = (coursesQuery.data ?? []).map((c: any) => {
      const perf = perfById.get(c.id);
      const testsTaken = Number(perf?.total_tests_taken) || 0;
      return {
        id: c.id,
        title: c.title,
        source_filename: c.source_filename,
        total_modules: c.total_modules || 0,
        used_fallback: !!c.used_fallback,
        parsing_status: c.parsing_status,
        created_at: c.created_at,
        modules_tested: Number(perf?.modules_tested) || 0,
        average_score: Number(perf?.overall_average_score) || 0,
        tests_taken: testsTaken,
        // The performance view falls back to created_at; only trust it once a test exists.
        last_studied_at: testsTaken > 0 ? perf?.last_studied_at ?? null : null,
      };
    });
    const activity = (c: CourseWithProgress) => new Date(c.last_studied_at ?? c.created_at).getTime();
    return merged.sort((a, b) => activity(b) - activity(a));
  }, [coursesQuery.data, perfQuery.data]);

  const { refetch: refetchCourses } = coursesQuery;
  const { refetch: refetchPerf } = perfQuery;
  const reload = useCallback(async () => {
    await Promise.all([refetchCourses(), refetchPerf()]);
  }, [refetchCourses, refetchPerf]);

  return {
    courses,
    // Only while there is nothing to show: cached courses stay visible during a refresh
    loading: coursesQuery.isPending,
    // A failed background refresh keeps showing the cached courses
    error: coursesQuery.isError && !coursesQuery.data ? 'Could not load your courses.' : null,
    reload,
    removeCourse: forgetCourse,
  };
}
