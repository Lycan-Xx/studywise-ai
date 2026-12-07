import { useMemo, useState } from 'react';
import { useLocation } from 'wouter';
import { BookOpen, Loader2, Plus, RefreshCw, Search, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { DropdownMenuItem } from '@/components/ui/dropdown-menu';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { CourseCard, CourseCardSkeleton } from '@/components/course/CourseCard';
import { useCoursesWithProgress, type CourseWithProgress } from '@/hooks/use-courses-with-progress';
import { useToast } from '@/hooks/use-toast';
import { ApiService } from '@/services/apiService';
import { refreshCourse } from '@/lib/queries';

/** Show the search box once there are enough courses for it to help. */
const SEARCH_THRESHOLD = 6;

export default function Library() {
  const [, setLocation] = useLocation();
  const { toast } = useToast();
  const { courses, loading, error, reload, removeCourse } = useCoursesWithProgress();
  const [query, setQuery] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = useState<CourseWithProgress | null>(null);

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return courses;
    return courses.filter(
      (c) => c.title.toLowerCase().includes(q) || c.source_filename?.toLowerCase().includes(q)
    );
  }, [courses, query]);

  const confirmDelete = async () => {
    const course = pendingDelete;
    if (!course) return;
    setPendingDelete(null);
    setBusyId(course.id);
    try {
      await ApiService.deleteCourse(course.id);
      removeCourse(course.id);
      toast({ title: 'Course deleted', description: course.title });
    } catch {
      toast({ title: 'Could not delete course', description: 'Please try again.', variant: 'destructive' });
    } finally {
      setBusyId(null);
    }
  };

  const regenerate = async (course: CourseWithProgress) => {
    setBusyId(course.id);
    try {
      await ApiService.retryCourseGeneration(course.id);
      refreshCourse(course.id);
      await reload();
      toast({ title: 'Modules rebuilt', description: course.title });
    } catch {
      toast({ title: 'Could not rebuild modules', description: 'Please try again in a minute.', variant: 'destructive' });
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="mx-auto max-w-5xl">
      <header className="mb-6 flex items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold text-studywise-gray-900">Library</h1>
          {!loading && !error && courses.length > 0 && (
            <p className="mt-1 text-sm text-studywise-gray-500">
              {courses.length} {courses.length === 1 ? 'course' : 'courses'}
            </p>
          )}
        </div>
        <Button onClick={() => setLocation('/dashboard')} className="gap-2">
          <Plus className="h-4 w-4" aria-hidden="true" />
          New course
        </Button>
      </header>

      {!loading && courses.length >= SEARCH_THRESHOLD && (
        <div className="relative mb-6 max-w-sm">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-studywise-gray-400" aria-hidden="true" />
          <Input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search courses"
            aria-label="Search courses"
            className="pl-9 bg-white"
          />
        </div>
      )}

      {loading ? (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3" aria-busy="true" aria-label="Loading courses">
          {Array.from({ length: 6 }).map((_, i) => (
            <CourseCardSkeleton key={i} />
          ))}
        </div>
      ) : error ? (
        <div className="rounded-xl border border-studywise-gray-200 bg-white py-16 text-center">
          <p className="text-studywise-gray-700">{error}</p>
          <Button variant="outline" onClick={reload} className="mt-4">
            Try again
          </Button>
        </div>
      ) : courses.length === 0 ? (
        <div className="rounded-xl border border-dashed border-studywise-gray-300 bg-white py-16 text-center">
          <BookOpen className="mx-auto h-10 w-10 text-studywise-gray-300" aria-hidden="true" />
          <h2 className="mt-4 font-medium text-studywise-gray-900">No courses yet</h2>
          <p className="mt-1 text-sm text-studywise-gray-500">Upload your notes to create your first course.</p>
          <Button onClick={() => setLocation('/dashboard')} className="mt-6">
            Create a course
          </Button>
        </div>
      ) : visible.length === 0 ? (
        <p className="py-16 text-center text-sm text-studywise-gray-500">
          No courses match “{query}”.
        </p>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {visible.map((course) => (
            <CourseCard
              key={course.id}
              course={course}
              busy={busyId === course.id}
              menu={
                <>
                  {course.used_fallback && (
                    <DropdownMenuItem onSelect={() => regenerate(course)}>
                      <RefreshCw className="mr-2 h-4 w-4" aria-hidden="true" />
                      Rebuild modules
                    </DropdownMenuItem>
                  )}
                  <DropdownMenuItem
                    onSelect={() => setPendingDelete(course)}
                    className="text-red-600 focus:text-red-700"
                  >
                    <Trash2 className="mr-2 h-4 w-4" aria-hidden="true" />
                    Delete
                  </DropdownMenuItem>
                </>
              }
              footer={
                course.used_fallback ? (
                  <div className="flex items-center justify-between gap-2 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800">
                    <span>Saved as a single module</span>
                    <button
                      onClick={() => regenerate(course)}
                      disabled={busyId === course.id}
                      className="inline-flex items-center gap-1 font-medium underline underline-offset-2 hover:text-amber-900"
                    >
                      {busyId === course.id && <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />}
                      Split into modules
                    </button>
                  </div>
                ) : undefined
              }
            />
          ))}
        </div>
      )}

      <AlertDialog open={!!pendingDelete} onOpenChange={(open) => !open && setPendingDelete(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete this course?</AlertDialogTitle>
            <AlertDialogDescription>
              “{pendingDelete?.title}” and all its test results will be permanently deleted.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={confirmDelete} className="bg-red-600 hover:bg-red-700">
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
