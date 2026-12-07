import { Check, Loader2 } from 'lucide-react';
import type { GenerationStage } from '@/stores/useCourseStore';
import type { IngestProgress } from '@/services/ingestService';

interface GenerationLoadingOverlayProps {
  isOpen: boolean;
  stage: GenerationStage | null;
  fileName?: string;
  /** Set while (or after) scanned pages are being read */
  ocrProgress?: IngestProgress | null;
}

const READING = { id: 'reading' as const, label: 'Reading your file' };
const OCR = { id: 'ocr' as const, label: 'Reading scanned pages' };
const ORGANIZING = { id: 'organizing' as const, label: 'Organising it into modules' };

export function GenerationLoadingOverlay({ isOpen, stage, fileName, ocrProgress }: GenerationLoadingOverlayProps) {
  if (!isOpen) return null;
  const hasOcr = stage === 'ocr' || !!ocrProgress;
  const STEPS: { id: GenerationStage; label: string }[] = hasOcr ? [READING, OCR, ORGANIZING] : [READING, ORGANIZING];
  const current = STEPS.findIndex((s) => s.id === stage);
  const ocrFinished = ocrProgress ? Math.min(ocrProgress.ocrDone + ocrProgress.failed, ocrProgress.ocrTotal) : 0;
  const ocrPercent = ocrProgress && ocrProgress.ocrTotal > 0 ? Math.round((ocrFinished / ocrProgress.ocrTotal) * 100) : 0;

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
                  {step.id === 'ocr' && ocrProgress && (
                    <span className="ml-1 text-studywise-gray-500">
                      · {ocrFinished} of {ocrProgress.ocrTotal}
                    </span>
                  )}
                  {done && <span className="sr-only"> (done)</span>}
                </span>
              </li>
            );
          })}
        </ol>

        {stage === 'ocr' && ocrProgress && (
          <div className="mt-5">
            <div
              className="h-1.5 w-full overflow-hidden rounded-full bg-studywise-gray-100"
              role="progressbar"
              aria-valuenow={ocrPercent}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-label="Scanned pages read"
            >
              <div className="h-full rounded-full bg-primary transition-all duration-500" style={{ width: `${ocrPercent}%` }} />
            </div>
            {(ocrProgress.total > ocrProgress.ocrTotal || ocrProgress.failed > 0) && (
              <p className="mt-2 text-xs text-studywise-gray-500">
                {ocrProgress.total > ocrProgress.ocrTotal &&
                  `${ocrProgress.total - ocrProgress.ocrTotal} typed page${ocrProgress.total - ocrProgress.ocrTotal === 1 ? '' : 's'} read instantly. `}
                {ocrProgress.failed > 0 && `${ocrProgress.failed} page${ocrProgress.failed === 1 ? '' : 's'} couldn't be read.`}
              </p>
            )}
          </div>
        )}

        <p className="mt-6 text-xs text-studywise-gray-500">
          {hasOcr
            ? 'Scanned pages take a few seconds each. Keep this tab open. If it closes, upload the same file again to continue where it stopped.'
            : 'Long documents can take up to a minute. Keep this tab open.'}
        </p>
      </div>
    </div>
  );
}
