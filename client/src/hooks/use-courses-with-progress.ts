import { useCallback, useEffect, useState } from 'react';
import { ApiService } from '@/services/apiService';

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
 * Shared by the dashboard ("Continue studying") and the library.
 */
export function useCoursesWithProgress() {
  const [courses, setCourses] = useState<CourseWithProgress[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const [coursesData, perfData] = await Promise.all([
        ApiService.getUserCourses(),
        ApiService.getCoursePerformance().catch(() => []),
      ]);
      const perfById = new Map<string, any>(
        (Array.isArray(perfData) ? perfData : []).map((p: any) => [p.course_id, p])
      );

      const merged: CourseWithProgress[] = (Array.isArray(coursesData) ? coursesData : []).map((c: any) => {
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
      merged.sort((a, b) => activity(b) - activity(a));
      setCourses(merged);
    } catch (err) {
      console.error('Failed to load courses:', err);
      setError('Could not load your courses.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const removeCourse = useCallback((id: string) => {
    setCourses((prev) => prev.filter((c) => c.id !== id));
  }, []);

  return { courses, loading, error, reload: load, removeCourse };
}
