import { useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, Check, Clock, Loader2, RotateCw, Sparkles } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { useLiveUpdates, type CourseProgress } from '@/lib/realtime';
import { useCourseStore, type GenerationFile, type GenerationRun } from '@/stores/useCourseStore';
import type { IngestProgress } from '@/services/ingestService';

interface GenerationLoadingOverlayProps {
  open: boolean;
  run: GenerationRun | null;
  onCancel: () => void;
  /** Retry is offered when the action can simply be run again */
  onRetry?: () => void;
  onDismiss: () => void;
}

type StepState = 'pending' | 'active' | 'done' | 'failed';

interface OverlayStep {
  key: string;
  label: string;
  state: StepState;
  detail?: string;
  /** Scanned-page progress, while they are being read */
  ocr?: IngestProgress | null;
  error?: string;
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

function formatElapsed(seconds: number): string {
  const minutes = Math.floor(seconds / 60);
  return `${minutes}:${String(seconds % 60).padStart(2, '0')}`;
}

function readDetail(file: GenerationFile): string | undefined {
  const parts: string[] = [];
  if (file.pages != null) parts.push(plural(file.pages, 'page'));
  if (file.words != null) parts.push(`${file.words.toLocaleString()} words`);
  if (file.headings != null) parts.push(file.headings > 0 ? plural(file.headings, 'heading') : 'no headings');
  return parts.length ? parts.join(' · ') : undefined;
}

function ocrDetail(ocr: IngestProgress, active: boolean): string {
  const finished = Math.min(ocr.ocrDone + ocr.failed, ocr.ocrTotal);
  if (active) {
    if (ocr.resumedPages && finished === ocr.resumedPages) {
      return `Continuing from where it stopped — ${ocr.resumedPages} already read`;
    }
    const base = `${finished} of ${ocr.ocrTotal} scanned pages`;
    return ocr.resumedPages ? `Continuing — ${base}` : base;
  }
  if (ocr.failed > 0) return `${ocr.ocrDone} of ${ocr.ocrTotal} read · ${ocr.failed} couldn't be read`;
  return `${ocr.ocrDone} of ${ocr.ocrTotal} read`;
}

function organizeLabel(file: GenerationFile, index: number, hasNotes: boolean): string {
  if (file.pastPaper) return hasNotes ? `Read the exam format from ${file.name}` : `Write study notes from ${file.name}`;
  return index === 0 ? `Organise ${file.name} into modules` : `Add ${file.name} to your course`;
}

function progressDetail(progress: CourseProgress): string | undefined {
  switch (progress.kind) {
    case 'split':
      return progress.untitled > 0
        ? `Split into ${plural(progress.modules, 'module')} — naming ${plural(progress.untitled, 'section')}…`
        : `Split into ${plural(progress.modules, 'module')}`;
    case 'titled':
      return `Split into ${plural(progress.modules, 'module')} — names ready`;
    case 'paper':
      return 'Reading the exam format…';
    case 'notes':
      if (progress.done === 0) return `Writing study notes for ${plural(progress.topics, 'topic')}…`;
      if (progress.done < progress.topics) return `Writing study notes · ${progress.done} of ${progress.topics} topics`;
      return `Study notes written for ${plural(progress.topics, 'topic')}`;
    default:
      return undefined;
  }
}

function organizeDetail(file: GenerationFile, state: StepState, writesNotes: boolean): string | undefined {
  if (state === 'failed') return undefined;
  if (state === 'done') {
    if (file.pastPaper && !writesNotes) return 'Exam format saved';
    return file.modules != null ? plural(file.modules, 'module') : undefined;
  }
  if (state === 'active') {
    if (file.progress) {
      const detail = progressDetail(file.progress);
      if (detail) return detail;
    }
    if (file.pastPaper) return writesNotes ? 'Reading the exam format, then writing notes…' : 'Reading the exam format…';
    return 'Splitting the text into modules…';
  }
  return undefined;
}

function buildSteps(run: GenerationRun): OverlayStep[] {
  const steps: OverlayStep[] = [];

  // Reading comes first for every file: nothing is created until all files can be read
  run.files.forEach((file, index) => {
    const readState: StepState =
      file.status === 'pending'
        ? 'pending'
        : file.status === 'reading'
        ? 'active'
        : file.status === 'failed' && file.failedStage === 'read'
        ? 'failed'
        : 'done';
    steps.push({
      key: `read-${index}`,
      label: `Read ${file.name}`,
      state: readState,
      detail: readState === 'failed' ? undefined : readDetail(file),
      error: readState === 'failed' ? file.error : undefined,
    });

    if (file.ocr) {
      const ocrState: StepState =
        file.status === 'ocr' ? 'active' : file.status === 'failed' && file.failedStage === 'ocr' ? 'failed' : 'done';
      steps.push({
        key: `ocr-${index}`,
        label: 'Read scanned pages',
        state: ocrState,
        detail: ocrState === 'failed' ? undefined : ocrDetail(file.ocr, ocrState === 'active'),
        ocr: ocrState === 'active' ? file.ocr : null,
        error: ocrState === 'failed' ? file.error : undefined,
      });
    }
  });

  // Then the modules are made: the first file creates the course, the rest are added to it
  let hasNotes = false;
  run.files.forEach((file, index) => {
    const organizeState: StepState =
      file.status === 'organizing'
        ? 'active'
        : file.status === 'done'
        ? 'done'
        : file.status === 'failed' && file.failedStage === 'organize'
        ? 'failed'
        : 'pending';
    const writesNotes = file.pastPaper && !hasNotes;
    steps.push({
      key: `organize-${index}`,
      label: organizeLabel(file, index, hasNotes),
      state: organizeState,
      detail: organizeDetail(file, organizeState, writesNotes),
      error: organizeState === 'failed' ? file.error : undefined,
    });
    if (!file.pastPaper) hasNotes = true;
  });

  return steps;
}

function buildRebuildSteps(run: GenerationRun): OverlayStep[] {
  const steps: OverlayStep[] = [];
  let hasNotes = false;
  run.files.forEach((file, index) => {
    const state: StepState =
      file.status === 'organizing'
        ? 'active'
        : file.status === 'done'
        ? 'done'
        : file.status === 'failed'
        ? 'failed'
        : 'pending';
    const writesNotes = file.pastPaper && !hasNotes;
    steps.push({
      key: `source-${index}`,
      label: rebuildSourceLabel(file, index, hasNotes),
      state,
      detail: organizeDetail(file, state, writesNotes),
      error: state === 'failed' ? file.error : undefined,
    });
    if (!file.pastPaper) hasNotes = true;
  });
  steps.push({
    key: 'replace',
    label: 'Replace the modules',
    state: run.saving ? 'active' : 'pending',
    detail: run.saving ? 'Starting the course fresh…' : 'Your text is kept; old modules and test results are replaced.',
  });
  return steps;
}

function rebuildSourceLabel(file: GenerationFile, index: number, hasNotes: boolean): string {
  if (!file.name) return `Source ${index + 1}`;
  if (file.pastPaper) return hasNotes ? `Read the exam format from ${file.name}` : `Write study notes from ${file.name}`;
  return `Rebuild modules from ${file.name}`;
}

function StepIcon({ state }: { state: StepState }) {
  if (state === 'done') return <Check className="h-3.5 w-3.5" aria-hidden="true" />;
  if (state === 'active') return <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />;
  if (state === 'failed') return <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />;
  return <span className="h-1.5 w-1.5 rounded-full bg-current" aria-hidden="true" />;
}

function OcrBar({ progress }: { progress: IngestProgress }) {
  const finished = Math.min(progress.ocrDone + progress.failed, progress.ocrTotal);
  const percent = progress.ocrTotal > 0 ? Math.round((finished / progress.ocrTotal) * 100) : 0;
  const typed = progress.total - progress.ocrTotal;
  return (
    <>
      <div
        className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-studywise-gray-100"
        role="progressbar"
        aria-valuenow={percent}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-label="Scanned pages read"
      >
        <div className="h-full rounded-full bg-primary transition-all duration-500" style={{ width: `${percent}%` }} />
      </div>
      {(typed > 0 || progress.failed > 0) && (
        <p className="mt-1 text-xs text-studywise-gray-400">
          {typed > 0 && `${plural(typed, 'typed page')} read instantly. `}
          {progress.failed > 0 && `${progress.failed} couldn't be read so far.`}
        </p>
      )}
    </>
  );
}

export function GenerationLoadingOverlay({ open, run, onCancel, onRetry, onDismiss }: GenerationLoadingOverlayProps) {
  const applyProgress = useCourseStore((s) => s.updateGenerationProgress);
  const [elapsed, setElapsed] = useState(0);
  const [announcement, setAnnouncement] = useState('');
  const activeRef = useRef<HTMLLIElement>(null);

  const startedAt = run?.startedAt ?? null;
  const running = run?.status === 'running';
  useEffect(() => {
    if (startedAt == null) return;
    const tick = () => setElapsed(Math.max(0, Math.floor((Date.now() - startedAt) / 1000)));
    tick();
    if (!running) return;
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [startedAt, running]);

  // Listen from the start so the channel is connected before modules are made
  useLiveUpdates(open && running, (event) => {
    if (event.type !== 'course_progress') return;
    const token = run?.token;
    if (token && event.progressId === token) applyProgress(token, event.progress);
  });

  const rebuilding = run?.kind === 'rebuild';
  const steps = useMemo(
    () => (run ? (run.kind === 'rebuild' ? buildRebuildSteps(run) : buildSteps(run)) : []),
    [run]
  );
  // Only work that has started or finished is shown: done steps stay in the
  // list as it grows live, pending steps wait until their turn comes.
  const visibleSteps = useMemo(() => steps.filter((step) => step.state !== 'pending'), [steps]);
  const waiting = running && !visibleSteps.some((step) => step.state === 'active' || step.state === 'failed');
  const displaySteps = useMemo<OverlayStep[]>(
    () =>
      waiting
        ? [
            ...visibleSteps,
            {
              key: 'working',
              label: rebuilding ? 'Working on your rebuilt course…' : 'Working on your course…',
              state: 'active',
            },
          ]
        : visibleSteps,
    [visibleSteps, waiting, rebuilding]
  );
  const active = displaySteps.find((step) => step.state === 'active');
  const activeKey = active?.key ?? '';
  const error = run?.status === 'failed' ? run.error ?? 'Something went wrong.' : null;

  useEffect(() => {
    activeRef.current?.scrollIntoView({ block: 'nearest' });
  }, [activeKey]);

  // Announce only step changes (not every page tick) to screen readers
  useEffect(() => {
    if (error) {
      setAnnouncement(`${rebuilding ? 'Could not rebuild' : 'Could not create'} the course. ${error}`);
    } else if (active) {
      setAnnouncement(active.detail ? `${active.label}: ${active.detail}` : active.label);
    }
  }, [activeKey, error, rebuilding]);

  if (!open || !run) return null;

  const current = run.files[run.current];
  const subtitle = rebuilding
    ? run.files.length > 0
      ? `Source ${run.current + 1} of ${run.files.length}${current?.name ? ` · ${current.name}` : ''}`
      : 'Reading your sources…'
    : run.files.length > 1 && current
    ? `File ${run.current + 1} of ${run.files.length} · ${current.name}`
    : current?.name;
  const hasOcr = run.files.some((file) => file.ocr);
  // Once modules are being made the server finishes regardless, so only reading can be stopped
  const cancellable =
    !rebuilding && running && !!current && (current.status === 'reading' || current.status === 'ocr');
  const hint = rebuilding
    ? 'Your source text is kept. The course starts fresh, and its new modules are formatted in the background.'
    : hasOcr
    ? 'Scanned pages take a few seconds each. Keep this tab open. If it closes, upload the same file again to continue where it stopped.'
    : 'Long documents can take up to a minute. Keep this tab open.';

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && !running) onDismiss();
      }}
    >
      <DialogContent
        hideClose
        aria-describedby={undefined}
        className="flex max-h-[calc(100dvh-2rem)] w-[calc(100vw-2rem)] max-w-sm flex-col gap-0 overflow-hidden rounded-xl border-0 bg-white p-5 shadow-xl sm:rounded-xl sm:p-6"
      >
        <div className="flex flex-shrink-0 items-start justify-between gap-3">
          <div className="min-w-0">
            <DialogTitle className="text-lg font-semibold text-studywise-gray-900">
              {error
                ? rebuilding
                  ? "Couldn't rebuild your course"
                  : "Couldn't create your course"
                : rebuilding
                ? 'Rebuilding your course'
                : 'Creating your course'}
            </DialogTitle>
            {subtitle && (
              <p className="mt-1 truncate text-sm text-studywise-gray-500" title={subtitle}>
                {subtitle}
              </p>
            )}
          </div>
          <span
            className="flex flex-shrink-0 items-center gap-1 text-xs tabular-nums text-studywise-gray-500"
            aria-label={`Elapsed ${formatElapsed(elapsed)}`}
          >
            <Clock className="h-3.5 w-3.5" aria-hidden="true" />
            {formatElapsed(elapsed)}
          </span>
        </div>

        <ol className="mt-5 min-h-0 min-w-0 shrink space-y-3 overflow-y-auto overflow-x-hidden overscroll-contain pr-1">
          {displaySteps.map((step) => (
            <li key={step.key} ref={step.state === 'active' ? activeRef : undefined} className="flex gap-3">
              <span
                className={`mt-0.5 flex h-6 w-6 flex-shrink-0 items-center justify-center rounded-full border ${
                  step.state === 'done'
                    ? 'border-primary bg-primary text-white'
                    : step.state === 'active'
                    ? 'border-primary text-primary'
                    : step.state === 'failed'
                    ? 'border-red-300 bg-red-50 text-red-600'
                    : 'border-studywise-gray-200 text-studywise-gray-300'
                }`}
              >
                <StepIcon state={step.state} />
              </span>
              <div className="min-w-0 flex-1">
                <p
                  className={`truncate text-sm ${
                    step.state === 'active'
                      ? 'font-medium text-studywise-gray-900'
                      : step.state === 'done'
                      ? 'text-studywise-gray-600'
                      : step.state === 'failed'
                      ? 'font-medium text-studywise-gray-900'
                      : 'text-studywise-gray-400'
                  }`}
                  title={step.label}
                >
                  {step.state === 'done' && <span className="sr-only">Done: </span>}
                  {step.state === 'active' && <span className="sr-only">In progress: </span>}
                  {step.state === 'failed' && <span className="sr-only">Failed: </span>}
                  {step.label}
                </p>
                {step.detail && (
                  <p className={`mt-0.5 break-words text-xs ${step.state === 'failed' ? 'text-red-700' : 'text-studywise-gray-500'}`}>
                    {step.detail}
                  </p>
                )}
                {step.ocr && <OcrBar progress={step.ocr} />}
                {step.error && !error && <p className="mt-0.5 break-words text-xs text-red-700">{step.error}</p>}
              </div>
            </li>
          ))}
        </ol>

        {error ? (
          <div className="mt-5 flex-shrink-0">
            <div
              className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2.5 text-sm text-red-800"
              role="alert"
            >
              <AlertTriangle className="mt-0.5 h-4 w-4 flex-shrink-0" aria-hidden="true" />
              <span className="min-w-0 break-words">{error}</span>
            </div>
            <div className="mt-4 flex gap-2">
              {onRetry && (
                <Button onClick={onRetry} className="flex-1 gap-1.5">
                  <RotateCw className="h-4 w-4" aria-hidden="true" />
                  Try again
                </Button>
              )}
              <Button variant="outline" onClick={onDismiss} className="flex-1">
                Back
              </Button>
            </div>
          </div>
        ) : (
          <div className="mt-5 flex-shrink-0">
            {cancellable && (
              <Button variant="outline" onClick={onCancel} className="w-full">
                Cancel
              </Button>
            )}
            <p className={`${cancellable ? 'mt-3' : ''} text-xs text-studywise-gray-500`}>{hint}</p>
            <p className="mt-2 flex items-start gap-1.5 text-xs text-studywise-gray-400">
              <Sparkles className="mt-px h-3.5 w-3.5 flex-shrink-0" aria-hidden="true" />
              <span>After your course opens, its modules are made easier to read in the background.</span>
            </p>
          </div>
        )}

        <p className="sr-only" role="status" aria-live="polite">
          {announcement}
        </p>
      </DialogContent>
    </Dialog>
  );
}
