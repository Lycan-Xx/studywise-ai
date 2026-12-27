import { useEffect, useState, type ReactNode } from 'react';
import { AlertTriangle, Loader2, RefreshCw } from 'lucide-react';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '../ui/sheet';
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
import { Input } from '../ui/input';
import { Label } from '../ui/label';
import { Textarea } from '../ui/textarea';
import { RadioGroup, RadioGroupItem } from '../ui/radio-group';
import { useIsMobile } from '@/hooks/use-mobile';
import { useToast } from '@/hooks/use-toast';
import { useCourseSettings, type ModuleLength, type RebuildStatus } from '@/lib/queries';
import { useCourseStore, type Course, type RebuildOutcome } from '../../stores/useCourseStore';
import { QuestionSettingsSection } from './QuestionSettingsSection';
import { CourseSourcesSection } from './CourseSourcesSection';

const TITLE_MAX = 150;
const CONTEXT_MAX = 2000;

const LENGTHS: Array<{ value: ModuleLength; label: string; hint: string }> = [
  { value: 'short', label: 'Shorter', hint: 'More modules, about 5 minutes each. Good for short revision sessions.' },
  { value: 'standard', label: 'Standard', hint: 'About 10 minutes each.' },
  { value: 'long', label: 'Longer', hint: 'Fewer, chapter-sized modules.' },
];

interface CourseSettingsSheetProps {
  course: Course;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The modules were rebuilt (old module ids no longer exist) */
  onRebuilt: (outcome: RebuildOutcome) => void;
}

/**
 * Everything about how a course is built: its title, the student's
 * instructions, its sources, and rebuilding its modules.
 */
export function CourseSettingsSheet({ course, open, onOpenChange, onRebuilt }: CourseSettingsSheetProps) {
  const isMobile = useIsMobile();
  const { toast } = useToast();
  const { updateCourse, rebuildCourse, isGenerating } = useCourseStore();
  const settings = useCourseSettings(course.id, open);

  const [title, setTitle] = useState(course.title);
  const [context, setContext] = useState(course.user_context ?? '');
  const [length, setLength] = useState<ModuleLength>('standard');
  const [saving, setSaving] = useState<'title' | 'context' | null>(null);
  const [confirmRebuild, setConfirmRebuild] = useState(false);
  const [sourcesBusy, setSourcesBusy] = useState(false);

  // Start from the saved values each time the panel opens
  useEffect(() => {
    if (!open) return;
    setTitle(course.title);
    setContext(course.user_context ?? '');
  }, [open, course.id]);
  useEffect(() => {
    if (settings.data) setLength(settings.data.module_length);
  }, [settings.data?.module_length]);

  const savedContext = course.user_context ?? '';
  const titleDirty = title.trim() !== course.title && title.trim().length > 0;
  const contextDirty = context.trim() !== savedContext.trim();
  const rebuild = settings.data?.rebuild ?? null;
  const rebuildUnavailable = !!settings.data?.migration_needed || !rebuild;
  const noneLeft = !!rebuild && rebuild.leftToday <= 0;
  const resultsCount = settings.data?.results_count ?? null;
  const resultsLabel =
    resultsCount === null ? 'all your test results' : `${resultsCount} test result${resultsCount === 1 ? '' : 's'}`;

  const save = async (field: 'title' | 'context') => {
    setSaving(field);
    try {
      if (field === 'title') {
        await updateCourse(course.id, { title: title.trim() });
        toast({ title: 'Title saved' });
      } else {
        await updateCourse(course.id, { user_context: context.trim() || null });
        toast({
          title: 'Instructions saved',
          description: 'Your next test and simplified explanations follow them. Rebuild the course to apply them to module titles and key points too.',
        });
      }
    } catch (err) {
      toast({ title: 'Could not save', description: err instanceof Error ? err.message : 'Please try again.', variant: 'destructive' });
    } finally {
      setSaving(null);
    }
  };

  const runRebuild = async () => {
    setConfirmRebuild(false);
    try {
      // Unsaved instructions are what the student wants the rebuild to use
      if (contextDirty) await updateCourse(course.id, { user_context: context.trim() || null });
      const outcome = await rebuildCourse(course.id, length);
      toast({
        title: 'Course rebuilt',
        description:
          `${outcome.modulesAfter} module${outcome.modulesAfter === 1 ? '' : 's'} (was ${outcome.modulesBefore}).` +
          (outcome.resultsDeleted > 0 ? ' Your test scores for this course start fresh.' : ''),
      });
      onRebuilt(outcome);
    } catch (err) {
      toast({
        title: 'Could not rebuild the course',
        description: `${err instanceof Error ? err.message : 'Please try again.'} Your course was left as it was.`,
        variant: 'destructive',
      });
      void settings.refetch();
    }
  };

  return (
    <>
      <Sheet open={open} onOpenChange={(next) => !isGenerating && !sourcesBusy && onOpenChange(next)}>
        <SheetContent
          side={isMobile ? 'bottom' : 'right'}
          className={isMobile ? 'max-h-[92dvh] overflow-y-auto rounded-t-2xl' : 'w-full overflow-y-auto sm:max-w-md'}
        >
          <SheetHeader className="text-left">
            <SheetTitle>Course settings</SheetTitle>
            <SheetDescription>How this course is built and what your tests focus on.</SheetDescription>
          </SheetHeader>

          <div className="mt-6 space-y-8 pb-4">
            <Section title="Title">
              <div className="flex gap-2">
                <Input
                  value={title}
                  maxLength={TITLE_MAX}
                  onChange={(e) => setTitle(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && titleDirty && void save('title')}
                  aria-label="Course title"
                />
                <Button onClick={() => save('title')} disabled={!titleDirty || saving !== null} className="flex-shrink-0">
                  {saving === 'title' ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : 'Save'}
                </Button>
              </div>
            </Section>

            <Section
              title="Instructions"
              description="Tell the app about this course: your level, the exam format, what your lecturer stresses. Tests, answer explanations and the simplified explanation follow these notes."
            >
              <Label htmlFor="course-instructions" className="sr-only">
                Instructions
              </Label>
              <Textarea
                id="course-instructions"
                value={context}
                maxLength={CONTEXT_MAX}
                rows={5}
                onChange={(e) => setContext(e.target.value)}
                placeholder="e.g. I'm a beginner and find the textbook hard to follow — explain with simple everyday examples. The exam has 40 multiple-choice questions and 3 essays; the lecturer focuses on definitions and calculations."
              />
              <div className="mt-2 flex items-center justify-between gap-3">
                <span className="text-xs text-studywise-gray-400">
                  {context.length} / {CONTEXT_MAX}
                </span>
                <Button onClick={() => save('context')} disabled={!contextDirty || saving !== null} size="sm">
                  {saving === 'context' && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
                  Save instructions
                </Button>
              </div>
            </Section>

            <Section title="Questions" description="Used for this course's module tests and final exam.">
              {settings.data && <QuestionSettingsSection courseId={course.id} settings={settings.data} />}
            </Section>

            <Section title="Sources" description="The material this course is built from.">
              <CourseSourcesSection
                courseId={course.id}
                fallbackSource={{
                  id: null,
                  filename: course.source_filename ?? null,
                  file_type: course.source_file_type ?? null,
                  added_at: course.created_at,
                  characters: null,
                  words: null,
                  modules: null,
                  results: null,
                }}
                settings={settings.data}
                loading={settings.isLoading}
                onBusyChange={setSourcesBusy}
                disabled={isGenerating}
              />
            </Section>

            {settings.data?.paper_gaps && settings.data.paper_gaps.length > 0 && (
              <p className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900">
                Your past paper tests topics your handouts don't seem to cover: {settings.data.paper_gaps.join(', ')}. Exam
                questions can't be written for them until you add material that does.
              </p>
            )}

            <Section
              title="Rebuild"
              description="Rebuilds the modules from your sources with your current instructions: new titles and key points, in the module length you choose, and simplified explanations are written fresh as you open them. All your text is kept."
            >
              <p className="mb-3 flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs font-medium text-red-800">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 flex-shrink-0" aria-hidden="true" />
                {resultsCount === 0
                  ? 'Rebuilding starts the course fresh. You have no test scores in it yet, so nothing is lost.'
                  : `Rebuilding starts the course fresh: it deletes ${resultsLabel} for this course, including final exams. This can't be undone.`}
              </p>
              {settings.data?.instructions_changed && !contextDirty && (
                <p className="mb-3 flex items-start gap-2 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900">
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 flex-shrink-0" aria-hidden="true" />
                  Your instructions changed since this course was built. New tests and simplified explanations already follow them — rebuild to apply them to module titles and key points too.
                </p>
              )}

              <RadioGroup value={length} onValueChange={(v) => setLength(v as ModuleLength)} className="space-y-1" aria-label="Module length">
                {LENGTHS.map((l) => (
                  <Label
                    key={l.value}
                    htmlFor={`length-${l.value}`}
                    className="flex cursor-pointer items-start gap-3 rounded-lg border border-studywise-gray-200 px-3 py-2.5 font-normal has-[[data-state=checked]]:border-primary"
                  >
                    <RadioGroupItem id={`length-${l.value}`} value={l.value} className="mt-0.5" />
                    <span>
                      <span className="block text-sm font-medium text-studywise-gray-900">
                        {l.label}
                        {settings.data?.module_length === l.value && <span className="ml-1.5 text-xs font-normal text-studywise-gray-400">(current)</span>}
                      </span>
                      <span className="block text-xs text-studywise-gray-500">{l.hint}</span>
                    </span>
                  </Label>
                ))}
              </RadioGroup>

              <Button onClick={() => setConfirmRebuild(true)} disabled={isGenerating || sourcesBusy || rebuildUnavailable || noneLeft} className="mt-4 w-full gap-2">
                {isGenerating ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <RefreshCw className="h-4 w-4" aria-hidden="true" />}
                {isGenerating ? 'Rebuilding… (about half a minute)' : 'Rebuild course'}
              </Button>
              <RebuildNote loading={settings.isLoading} unavailable={rebuildUnavailable} status={rebuild} />
            </Section>
          </div>
        </SheetContent>
      </Sheet>

      <AlertDialog open={confirmRebuild} onOpenChange={setConfirmRebuild}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{resultsCount === 0 ? 'Rebuild this course?' : 'Rebuild and delete your scores?'}</AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="space-y-3">
                {resultsCount !== 0 && (
                  <p className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 font-medium text-red-800">
                    This permanently deletes {resultsLabel} for this course, including final exams. Your progress in
                    this course starts again from zero.
                  </p>
                )}
                <p>
                  The modules will be rebuilt as {LENGTHS.find((l) => l.value === length)!.label.toLowerCase()} modules
                  {contextDirty ? ' with the instructions you just wrote (they will be saved)' : ' with your current instructions'}.
                  All your text is kept. Formatting the new modules takes a few minutes after that.
                  {rebuild && ` You can rebuild this course ${rebuild.leftToday} more time${rebuild.leftToday === 1 ? '' : 's'} today.`}
                </p>
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={runRebuild} className={resultsCount === 0 ? undefined : 'bg-red-600 hover:bg-red-700'}>
              {resultsCount === 0 ? 'Rebuild' : 'Delete scores and rebuild'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

function Section({ title, description, children }: { title: string; description?: string; children: ReactNode }) {
  return (
    <section>
      <h3 className="text-sm font-semibold text-studywise-gray-900">{title}</h3>
      {description && <p className="mb-3 mt-1 text-xs leading-relaxed text-studywise-gray-500">{description}</p>}
      <div className={description ? '' : 'mt-2'}>{children}</div>
    </section>
  );
}

function RebuildNote({ loading, unavailable, status }: { loading: boolean; unavailable: boolean; status: RebuildStatus | null }) {
  if (loading) return null;
  const note = 'mt-2 text-center text-xs text-studywise-gray-500';
  if (unavailable || !status) return <p className={note}>Rebuilding isn't available yet. Please try again later.</p>;
  if (status.leftToday <= 0) {
    return (
      <p className={note}>
        No rebuilds left today
        {status.nextAt ? `. The next one is available at ${new Date(status.nextAt).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}.` : '.'}
      </p>
    );
  }
  return (
    <div className={note}>
      <p>
        {status.leftToday} of {status.limit} rebuilds left today.
      </p>
      {status.last?.status === 'failed' && status.last.error !== 'Interrupted' && (
        <p className="mt-1 text-amber-700">The last rebuild didn't finish, and the course was left as it was.</p>
      )}
    </div>
  );
}

function formatDate(iso: string | null | undefined): string {
  if (!iso) return '';
  return new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}
