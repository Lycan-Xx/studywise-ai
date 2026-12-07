import { Check, Loader2 } from 'lucide-react';
import type { GenerationStage } from '@/stores/useCourseStore';

interface GenerationLoadingOverlayProps {
  isOpen: boolean;
  stage: GenerationStage | null;
  fileName?: string;
}

const STEPS: { id: GenerationStage; label: string }[] = [
  { id: 'reading', label: 'Reading your file' },
  { id: 'organizing', label: 'Organising it into modules' },
];

export function GenerationLoadingOverlay({ isOpen, stage, fileName }: GenerationLoadingOverlayProps) {
  if (!isOpen) return null;
  const current = STEPS.findIndex((s) => s.id === stage);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-sm p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="generation-title"
    >
      <div className="w-full max-w-sm rounded-xl bg-white p-6 shadow-xl">
        <h3 id="generation-title" className="text-lg font-semibold text-studywise-gray-900">
          Creating your course
        </h3>
        {fileName && (
          <p className="mt-1 text-sm text-studywise-gray-500 truncate">{fileName}</p>
        )}

        <ol className="mt-6 space-y-4" aria-live="polite">
          {STEPS.map((step, i) => {
            const done = current > i;
            const active = current === i;
            return (
              <li key={step.id} className="flex items-center gap-3">
                <span
                  className={`flex h-6 w-6 flex-shrink-0 items-center justify-center rounded-full border ${
                    done
                      ? 'border-primary bg-primary text-white'
                      : active
                      ? 'border-primary text-primary'
                      : 'border-studywise-gray-200 text-studywise-gray-300'
                  }`}
                >
                  {done ? (
                    <Check className="h-3.5 w-3.5" aria-hidden="true" />
                  ) : active ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                  ) : (
                    <span className="h-1.5 w-1.5 rounded-full bg-current" aria-hidden="true" />
                  )}
                </span>
                <span
                  className={`text-sm ${
                    active ? 'font-medium text-studywise-gray-900' : done ? 'text-studywise-gray-600' : 'text-studywise-gray-400'
                  }`}
                >
                  {step.label}
                  {done && <span className="sr-only"> (done)</span>}
                </span>
              </li>
            );
          })}
        </ol>

        <p className="mt-6 text-xs text-studywise-gray-500">
          Long documents can take up to a minute. Keep this tab open.
        </p>
      </div>
    </div>
  );
}
