import type { ReactNode } from 'react';
import { Link } from 'wouter';
import { Loader2, MoreHorizontal } from 'lucide-react';
import { Skeleton } from '@/components/ui/skeleton';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import type { CourseWithProgress } from '@/hooks/use-courses-with-progress';
import { percent, scoreTone, timeAgo } from '@/lib/format';

interface CourseCardProps {
  course: CourseWithProgress;
  /** Items for the "⋯" menu (DropdownMenuItem elements). No menu when omitted. */
  menu?: ReactNode;
  /** Extra content under the progress bar, e.g. a notice with an action. */
  footer?: ReactNode;
  busy?: boolean;
}

export function CourseCard({ course, menu, footer, busy }: CourseCardProps) {
  const progress = percent(course.modules_tested, course.total_modules);
  const started = course.tests_taken > 0;
  const processing = course.parsing_status === 'processing';

  return (
    <div
      className={`relative min-w-0 rounded-xl border border-studywise-gray-200 bg-white transition-shadow hover:shadow-md focus-within:ring-2 focus-within:ring-primary/40 ${
        busy ? 'opacity-60 pointer-events-none' : ''
      }`}
    >
      <Link
        href={`/courses/${course.id}`}
        className="block p-5 focus:outline-none"
        title={course.source_filename}
      >
        <h3 className="font-semibold text-studywise-gray-900 line-clamp-2 pr-8 sm:min-h-[3rem] [overflow-wrap:anywhere]">
          {course.title}
        </h3>
        <p className="mt-1 text-sm text-studywise-gray-500">
          {course.total_modules} {course.total_modules === 1 ? 'module' : 'modules'}
          {' · '}
          {started ? `studied ${timeAgo(course.last_studied_at)}` : `added ${timeAgo(course.created_at)}`}
        </p>

        {processing ? (
          <p className="mt-4 flex items-center gap-2 text-sm text-studywise-gray-600">
            <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
            Organising modules…
          </p>
        ) : (
          <div className="mt-4">
            <div className="flex items-baseline justify-between text-xs mb-1.5">
              <span className="text-studywise-gray-500">
                {course.modules_tested}/{course.total_modules} tested
              </span>
              {started ? (
                <span className={`font-semibold ${scoreTone(course.average_score)}`}>
                  {Math.round(course.average_score)}% avg
                </span>
              ) : (
                <span className="text-studywise-gray-400">Not started</span>
              )}
            </div>
            <div className="h-1.5 w-full rounded-full bg-studywise-gray-100" aria-hidden="true">
              <div className="h-1.5 rounded-full bg-primary transition-all" style={{ width: `${progress}%` }} />
            </div>
          </div>
        )}
      </Link>

      {footer && <div className="px-5 pb-5 -mt-1">{footer}</div>}

      {menu && (
        <div className="absolute top-3 right-3">
          <DropdownMenu>
            <DropdownMenuTrigger
              className="rounded-md p-1.5 text-studywise-gray-400 hover:bg-studywise-gray-100 hover:text-studywise-gray-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
              aria-label={`Options for ${course.title}`}
            >
              {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <MoreHorizontal className="w-4 h-4" />}
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">{menu}</DropdownMenuContent>
          </DropdownMenu>
        </div>
      )}
    </div>
  );
}

/** Placeholder with the same footprint as CourseCard. */
export function CourseCardSkeleton() {
  return (
    <div className="rounded-xl border border-studywise-gray-200 bg-white p-5" aria-hidden="true">
      <Skeleton className="h-5 w-3/4" />
      <Skeleton className="h-5 w-1/2 mt-2" />
      <Skeleton className="h-4 w-2/5 mt-3" />
      <div className="mt-5 flex justify-between">
        <Skeleton className="h-3 w-16" />
        <Skeleton className="h-3 w-12" />
      </div>
      <Skeleton className="h-1.5 w-full mt-2" />
    </div>
  );
}
