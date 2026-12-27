import { useRef, useState } from 'react';
import { FileText, Image as ImageIcon, Loader2, Plus, Trash2, X } from 'lucide-react';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '../ui/alert-dialog';
import { Button } from '../ui/button';
import { Checkbox } from '../ui/checkbox';
import { ACCEPTED_EXTENSIONS, validateUpload } from '../dashboard/FileUploadZone';
import { useToast } from '@/hooks/use-toast';
import { isImageFile } from '@/utils/pageExtractor';
import type { CourseSettings, CourseSource } from '@/lib/queries';
import { useCourseStore, type SourceProgress } from '../../stores/useCourseStore';

interface CourseSourcesSectionProps {
  courseId: string;
  fallbackSource: CourseSource;
  settings: CourseSettings | undefined;
  loading: boolean;
  /** Something is being added or removed (the panel stays open meanwhile) */
  onBusyChange: (busy: boolean) => void;
  /** Another change to the modules is running (a rebuild) */
  disabled: boolean;
}

const isPaged = (file: File) => isImageFile(file) || file.name.toLowerCase().endsWith('.pdf');

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/**
 * The material a course is built from. Adding a file makes new modules after
 * the existing ones (scores kept); removing one deletes its modules.
 */
export function CourseSourcesSection({ courseId, fallbackSource, settings, loading, onBusyChange, disabled }: CourseSourcesSectionProps) {
  const { toast } = useToast();
  const { addSource, removeSource } = useCourseStore();
  const inputRef = useRef<HTMLInputElement>(null);

  const [picked, setPicked] = useState<File | null>(null);
  const [handwritten, setHandwritten] = useState(false);
  const [pastPaper, setPastPaper] = useState(false);
  const [progress, setProgress] = useState<SourceProgress | null>(null);
  const [removing, setRemoving] = useState<CourseSource | null>(null);
  const [removingId, setRemovingId] = useState<string | null>(null);

  const sources = settings?.sources ?? [fallbackSource];
  const enabled = !!settings?.sources_enabled;
  const max = settings?.max_sources ?? 10;
  const full = sources.length >= max;
  const busy = progress !== null || removingId !== null;

  const choose = (file: File | undefined) => {
    if (!file) return;
    const problem = validateUpload(file);
    if (problem) {
      toast({ title: 'Can\'t use this file', description: problem, variant: 'destructive' });
      return;
    }
    setPicked(file);
    setHandwritten(false);
    setPastPaper(false);
  };

  const add = async () => {
    if (!picked) return;
    onBusyChange(true);
    setProgress({ stage: 'reading' });
    try {
      const outcome = await addSource(courseId, picked, { handwritten, pastPaper }, setProgress);
      toast({
        title: 'Material added',
        description:
          (outcome.modulesAdded === 0
            ? 'No new modules: this paper now sets your exam format and which topics get more questions. Your scores are kept.'
            : `${plural(outcome.modulesAdded, 'new module')} after your current ones. Your scores are kept.`) +
          (outcome.notice ? ` ${outcome.notice}` : ''),
      });
      setPicked(null);
    } catch (err) {
      toast({
        title: 'Could not add the material',
        description: `${err instanceof Error ? err.message : 'Please try again.'} Your course was left as it was.`,
        variant: 'destructive',
      });
    } finally {
      setProgress(null);
      onBusyChange(false);
    }
  };

  const remove = async () => {
    const source = removing;
    setRemoving(null);
    if (!source?.id) return;
    onBusyChange(true);
    setRemovingId(source.id);
    try {
      const outcome = await removeSource(courseId, source.id);
      toast({
        title: 'Source removed',
        description:
          `${plural(outcome.modulesRemoved, 'module')} removed.` +
          (outcome.resultsDeleted > 0 ? ` ${plural(outcome.resultsDeleted, 'test result')} deleted.` : ''),
      });
    } catch (err) {
      toast({
        title: 'Could not remove the source',
        description: `${err instanceof Error ? err.message : 'Please try again.'} Your course was left as it was.`,
        variant: 'destructive',
      });
    } finally {
      setRemovingId(null);
      onBusyChange(false);
    }
  };

  return (
    <>
      {loading ? (
        <p className="text-sm text-studywise-gray-400">Loading…</p>
      ) : (
        <ul className="space-y-2">
          {sources.map((s, i) => (
            <li key={s.id ?? i} className="flex items-start gap-3 rounded-lg border border-studywise-gray-200 px-3 py-2.5">
              <FileText className="mt-0.5 h-4 w-4 flex-shrink-0 text-studywise-gray-400" aria-hidden="true" />
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium text-studywise-gray-900" title={s.filename ?? undefined}>
                  {s.filename || 'Uploaded text'}
                  {s.kind === 'past_paper' && (
                    <span className="ml-1.5 rounded bg-primary/10 px-1.5 py-0.5 align-middle text-[10px] font-medium uppercase tracking-wide text-primary">
                      Past paper
                    </span>
                  )}
                </p>
                <p className="text-xs text-studywise-gray-500">
                  {[
                    s.words ? `${s.words.toLocaleString()} words` : null,
                    s.kind === 'past_paper' && (s.modules ?? 0) === 0
                      ? 'Sets exam format'
                      : s.modules != null
                      ? plural(s.modules, 'module')
                      : null,
                    `added ${formatDate(s.added_at)}`,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </p>
              </div>
              {enabled && s.id && sources.length > 1 && (
                <button
                  onClick={() => setRemoving(s)}
                  disabled={busy || disabled}
                  aria-label={`Remove ${s.filename || 'this source'}`}
                  className="-mr-1 flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-md text-studywise-gray-400 hover:bg-red-50 hover:text-red-600 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 disabled:pointer-events-none disabled:opacity-50"
                >
                  {removingId === s.id ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Trash2 className="h-4 w-4" aria-hidden="true" />}
                </button>
              )}
            </li>
          ))}
        </ul>
      )}

      {enabled && !loading && (
        <div className="mt-3">
          <input
            ref={inputRef}
            type="file"
            accept={ACCEPTED_EXTENSIONS.join(',')}
            className="hidden"
            onChange={(e) => {
              choose(e.target.files?.[0]);
              e.target.value = '';
            }}
          />

          {picked ? (
            <div className="space-y-3 rounded-lg border border-primary/40 bg-primary/5 p-3">
              <div className="flex items-start gap-3">
                {isImageFile(picked) ? (
                  <ImageIcon className="mt-0.5 h-4 w-4 flex-shrink-0 text-primary" aria-hidden="true" />
                ) : (
                  <FileText className="mt-0.5 h-4 w-4 flex-shrink-0 text-primary" aria-hidden="true" />
                )}
                <p className="min-w-0 flex-1 truncate text-sm font-medium text-studywise-gray-900">{picked.name}</p>
                {!progress && (
                  <button
                    onClick={() => setPicked(null)}
                    aria-label="Don't add this file"
                    className="-mr-1 -mt-1 flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-md text-studywise-gray-500 hover:bg-white"
                  >
                    <X className="h-4 w-4" aria-hidden="true" />
                  </button>
                )}
              </div>

              {isPaged(picked) && !progress && (
                <label className="flex items-start gap-2.5 text-xs">
                  <Checkbox checked={handwritten} onCheckedChange={(c) => setHandwritten(c === true)} className="mt-0.5" />
                  <span>
                    <span className="font-medium text-studywise-gray-900">These are handwritten notes</span>
                    <span className="block text-studywise-gray-500">Reads handwriting more carefully.</span>
                  </span>
                </label>
              )}

              {!progress && (
                <label className="flex items-start gap-2.5 text-xs">
                  <Checkbox checked={pastPaper} onCheckedChange={(c) => setPastPaper(c === true)} className="mt-0.5" />
                  <span>
                    <span className="font-medium text-studywise-gray-900">This is a past question paper</span>
                    <span className="block text-studywise-gray-500">
                      With handouts in the course, it only sets the exam format and topic weights. Alone, it gets AI-written notes.
                    </span>
                  </span>
                </label>
              )}

              {progress ? (
                <p className="flex items-center gap-2 text-xs text-studywise-gray-600" aria-live="polite">
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                  {progressLabel(progress)}
                </p>
              ) : (
                <Button onClick={add} disabled={disabled} size="sm" className="w-full gap-1.5">
                  <Plus className="h-4 w-4" aria-hidden="true" />
                  Add to this course
                </Button>
              )}
            </div>
          ) : (
            <Button
              variant="outline"
              onClick={() => inputRef.current?.click()}
              disabled={busy || disabled || full}
              className="w-full gap-1.5"
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              Add material
            </Button>
          )}

          <p className="mt-2 text-xs text-studywise-gray-500">
            {full
              ? `This course has the most sources it can (${max}). Remove one to add another.`
              : 'Lecture notes, handouts, a textbook chapter: each file becomes new modules after your current ones. Your scores are kept.'}
          </p>
        </div>
      )}

      <AlertDialog open={!!removing} onOpenChange={(open) => !open && setRemoving(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove this source?</AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="space-y-3">
                <p className="break-words">
                  “{removing?.filename || 'Uploaded text'}” and the {plural(removing?.modules ?? 0, 'module')} made from it will be
                  removed from this course.
                </p>
                {(removing?.results ?? 0) > 0 && (
                  <p className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 font-medium text-red-800">
                    This permanently deletes {plural(removing!.results!, 'test result')} for those modules. Final exam scores are
                    kept.
                  </p>
                )}
                <p>You can add the file again later, as new modules.</p>
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={remove} className="bg-red-600 hover:bg-red-700">
              {(removing?.results ?? 0) > 0 ? 'Delete scores and remove' : 'Remove'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

function progressLabel(p: SourceProgress): string {
  if (p.stage === 'ocr' && p.ocr) return `Reading scanned pages… ${p.ocr.ocrDone} of ${p.ocr.ocrTotal}`;
  if (p.stage === 'organizing') return 'Making modules…';
  return 'Reading the file…';
}

function formatDate(iso: string | null | undefined): string {
  if (!iso) return '';
  return new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}
