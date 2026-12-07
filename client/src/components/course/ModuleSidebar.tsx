import { CheckCircle2, ChevronLeft, GraduationCap, Settings2 } from 'lucide-react';
import { Link } from 'wouter';
import type { Course, Module } from '../../stores/useCourseStore';
import { scoreTone } from '@/lib/format';

export interface ModuleScore {
  attempts: number;
  average: number;
}

interface ModuleSidebarProps {
  course: Course;
  modules: Module[];
  currentModuleId: string;
  scores: Record<string, ModuleScore>;
  onSelect: (moduleId: string) => void;
  onTakeExam: () => void;
  /** Opens the course settings (title, instructions, sources, rebuild) */
  onOpenSettings?: () => void;
}

/** Module navigation. Rendered as a fixed column on desktop and inside a sheet on mobile. */
export function ModuleSidebar({ course, modules, currentModuleId, scores, onSelect, onTakeExam, onOpenSettings }: ModuleSidebarProps) {
  const testedCount = modules.filter((m) => scores[m.id]?.attempts > 0).length;

  return (
    <div className="flex h-full flex-col bg-white">
      <div className="border-b border-studywise-gray-100 p-4">
        <Link
          href="/library"
          className="inline-flex items-center gap-1.5 text-sm text-studywise-gray-500 transition-colors hover:text-primary"
        >
          <ChevronLeft className="h-4 w-4" aria-hidden="true" />
          Library
        </Link>
        <div className="mt-3 flex items-start gap-2">
          <h2 className="min-w-0 flex-1 font-semibold leading-snug text-studywise-gray-900 line-clamp-2" title={course.title}>
            {course.title}
          </h2>
          {onOpenSettings && (
            <button
              onClick={onOpenSettings}
              aria-label="Course settings"
              title="Course settings"
              className="-mr-1 -mt-0.5 flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-lg text-studywise-gray-500 transition-colors hover:bg-studywise-gray-100 hover:text-primary"
            >
              <Settings2 className="h-4 w-4" aria-hidden="true" />
            </button>
          )}
        </div>
        <p className="mt-1 text-sm text-studywise-gray-500">
          {testedCount} of {modules.length} {modules.length === 1 ? 'module' : 'modules'} tested
        </p>
      </div>

      <nav className="flex-1 overflow-y-auto p-3" aria-label="Modules">
        <ol className="space-y-0.5">
          {modules.map((module, i) => {
            const isActive = module.id === currentModuleId;
            const score = scores[module.id];
            const tested = score?.attempts > 0;
            return (
              <li key={module.id}>
                <button
                  onClick={() => onSelect(module.id)}
                  aria-current={isActive ? 'page' : undefined}
                  className={`flex w-full items-start gap-3 rounded-lg px-3 py-2.5 text-left transition-colors ${
                    isActive ? 'bg-primary/10' : 'hover:bg-studywise-gray-50'
                  }`}
                >
                  <span className="mt-0.5 flex h-5 w-5 flex-shrink-0 items-center justify-center">
                    {tested ? (
                      <CheckCircle2 className="h-4 w-4 text-emerald-500" aria-label="Tested" />
                    ) : (
                      <span className={`text-xs font-semibold ${isActive ? 'text-primary' : 'text-studywise-gray-400'}`}>
                        {i + 1}
                      </span>
                    )}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span
                      className={`block text-sm line-clamp-2 ${
                        isActive ? 'font-medium text-primary' : 'text-studywise-gray-700'
                      }`}
                    >
                      {module.title}
                    </span>
                    <span className="mt-0.5 block text-xs text-studywise-gray-500">
                      {module.estimated_read_time ? `${module.estimated_read_time} min read` : null}
                      {tested && (
                        <>
                          {module.estimated_read_time ? ' · ' : ''}
                          <span className={scoreTone(score.average)}>{Math.round(score.average)}%</span>
                        </>
                      )}
                    </span>
                  </span>
                </button>
              </li>
            );
          })}
        </ol>
      </nav>

      <div className="border-t border-studywise-gray-100 p-3">
        <button
          onClick={onTakeExam}
          className="flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left text-sm text-studywise-gray-700 transition-colors hover:bg-studywise-gray-50"
        >
          <GraduationCap className="h-4 w-4 text-primary" aria-hidden="true" />
          <span className="flex-1">
            <span className="block font-medium">Final exam</span>
            <span className="block text-xs text-studywise-gray-500">Questions from every module</span>
          </span>
        </button>
      </div>
    </div>
  );
}
