import type { UploadItem } from '@/stores/useCourseStore';
import { useState } from 'react';
import { Link, useLocation } from 'wouter';
import { ArrowRight, BookOpen, FileUp, ListChecks, Loader2, Plus } from 'lucide-react';
import { FileUploadZone } from '@/components/dashboard/FileUploadZone';
import { GenerationLoadingOverlay } from '@/components/dashboard/GenerationLoadingOverlay';
import { CourseCard, CourseCardSkeleton } from '@/components/course/CourseCard';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { useAuth } from '@/contexts/AuthContext';
import { useCourseStore } from '@/stores/useCourseStore';
import { useCoursesWithProgress } from '@/hooks/use-courses-with-progress';
import { DocumentProcessor } from '@/utils/documentProcessor';
import { prepareDocument, joinTextPages, isImageFile } from '@/utils/pageExtractor';
import { MAX_SCANNED_PAGES } from '@/services/ingestService';
import { Checkbox } from '@/components/ui/checkbox';
import { useToast } from '@/hooks/use-toast';
import { PageHeader } from '@/components/layout/PageHeader';

const MAX_FILES = 10;
const MAX_CONTEXT = 500;
const PREVIEW_CHARS = 5000;

function greeting(): string {
  const h = new Date().getHours();
  if (h < 12) return 'Good morning';
  if (h < 18) return 'Good afternoon';
  return 'Good evening';
}

export default function Dashboard() {
  const [, setLocation] = useLocation();
  const { user } = useAuth();
  const {
    generateCourse, isGenerating, generation, generationError, setGenerationError,
    clearGenerationNotice, cancelGeneration, dismissGeneration,
  } = useCourseStore();
  const { toast } = useToast();
  const { courses, loading: coursesLoading, error: coursesError, reload } = useCoursesWithProgress();

  const [items, setItems] = useState<UploadItem[]>([]);
  const [previewFile, setPreviewFile] = useState<File | null>(null);
  const [context, setContext] = useState('');
  const [showContext, setShowContext] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<{ open: boolean; loading: boolean; text: string }>({
    open: false,
    loading: false,
    text: '',
  });

  const firstName = (user?.user_metadata?.full_name || user?.user_metadata?.name || '').split(' ')[0];
  const shownError = error || generationError;

  const isPaged = (file: File | null) =>
    !!file && (isImageFile(file) || file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf'));

  const addFile = (file: File) => {
    setItems((list) => {
      if (list.some((i) => i.file.name === file.name && i.file.size === file.size)) return list;
      if (list.length >= MAX_FILES) {
        setError(`A course can have up to ${MAX_FILES} files.`);
        return list;
      }
      return [...list, { file }];
    });
    setError(null);
    setGenerationError(null);
  };
  const changeItem = (index: number, changes: Partial<UploadItem>) =>
    setItems((list) => list.map((item, i) => (i === index ? { ...item, ...changes } : item)));

  const handlePreview = async (selectedFile: File) => {
    setPreviewFile(selectedFile);
    setPreview({ open: true, loading: true, text: '' });
    try {
      if (isPaged(selectedFile)) {
        // Free preview: text-layer pages only; scanned pages are read (by AI) when the course is created
        const doc = await prepareDocument([selectedFile]);
        try {
          const text = joinTextPages(doc);
          const scanned = doc.imagePages.length;
          let note = '';
          if (scanned) {
            note = scanned === doc.totalPages
              ? `This is a scanned document (${doc.totalPages} page${doc.totalPages === 1 ? '' : 's'}). Its text will be read by AI when you create the course.`
              : `${scanned} of ${doc.totalPages} pages are scanned. Their text will be read by AI when you create the course; the typed pages are shown below.`;
            if (doc.totalPages > MAX_SCANNED_PAGES) {
              note += ` Scanned documents can have at most ${MAX_SCANNED_PAGES} pages for now, so split this one into parts first.`;
            }
          }
          setPreview({ open: true, loading: false, text: [note, text].filter(Boolean).join('\n\n') });
        } finally {
          doc.close();
        }
      } else {
        // Same extraction the course generator uses, so the preview shows exactly what will be sent
        const { text } = await DocumentProcessor.processFile(selectedFile);
        setPreview({ open: true, loading: false, text });
      }
    } catch (err) {
      setPreview({ open: false, loading: false, text: '' });
      setError(err instanceof Error ? err.message : 'Could not read this file.');
    }
  };

  const handleGenerate = async () => {
    if (!items.length) return;
    setError(null);
    try {
      const course = await generateCourse(items, context.trim() || undefined);
      const notice = useCourseStore.getState().generationNotice;
      if (notice) {
        toast({ title: 'Course created, with a note', description: notice });
        clearGenerationNotice();
      }
      setLocation(`/courses/${course.id}`);
    } catch {
      // generationError from the store is shown below
    }
  };

  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader
        title={`${greeting()}${firstName ? `, ${firstName}` : ''}`}
        description="Turn your notes into a course you can test yourself on."
        className="mb-8"
      />

      {/* Create a course */}
      <section aria-labelledby="create-heading" className="space-y-3">
        <h2 id="create-heading" className="sr-only">Create a course</h2>

        <FileUploadZone
          multiple
          file={null}
          onFileSelect={addFile}
          onClear={() => setItems([])}
          onInvalidFile={(msg) => setError(msg)}
          disabled={isGenerating}
        />

        {items.length > 0 && (
          <ul className="space-y-2" aria-label="Files for this course">
            {items.map((item, i) => (
              <li key={`${item.file.name}-${item.file.size}`} className="rounded-xl border border-studywise-gray-200 bg-white px-4 py-3 text-sm">
                <div className="flex items-center gap-2">
                  <span className="min-w-0 flex-1 truncate font-medium text-studywise-gray-900">{item.file.name}</span>
                  <Button variant="ghost" size="sm" onClick={() => handlePreview(item.file)} disabled={isGenerating}>
                    Preview
                  </Button>
                  <Button variant="ghost" size="sm" onClick={() => setItems((list) => list.filter((_, n) => n !== i))} disabled={isGenerating}>
                    Remove
                  </Button>
                </div>
                <div className="mt-1 flex flex-wrap gap-x-5 gap-y-2 text-studywise-gray-600">
                  {isPaged(item.file) && (
                    <label className="flex items-center gap-2">
                      <Checkbox checked={!!item.handwritten} onCheckedChange={(c) => changeItem(i, { handwritten: c === true })} disabled={isGenerating} />
                      Handwritten
                    </label>
                  )}
                  <label className="flex items-center gap-2">
                    <Checkbox checked={!!item.pastPaper} onCheckedChange={(c) => changeItem(i, { pastPaper: c === true })} disabled={isGenerating} />
                    Past question paper
                  </label>
                </div>
              </li>
            ))}
          </ul>
        )}

        {items.some((i) => i.pastPaper) && (
          <p className="text-xs text-studywise-gray-500">
            A past paper alone gets AI-written notes on its topics (check them). With handouts in the same course, it only sets the exam format and which topics get more questions.
          </p>
        )}

        {showContext ? (
          <div className="rounded-xl border border-studywise-gray-200 bg-white p-4">
            <label htmlFor="course-context" className="text-sm font-medium text-studywise-gray-900">
              Context <span className="font-normal text-studywise-gray-500">(optional)</span>
            </label>
            <textarea
              id="course-context"
              value={context}
              onChange={(e) => setContext(e.target.value)}
              placeholder="e.g. Second-year biology, chapter on cell structure"
              disabled={isGenerating}
              maxLength={MAX_CONTEXT}
              rows={2}
              autoFocus
              className="mt-2 w-full resize-none rounded-lg border border-studywise-gray-300 px-3 py-2 text-sm focus:border-transparent focus:outline-none focus:ring-2 focus:ring-primary disabled:opacity-50"
            />
            <p className="mt-1 text-right text-xs text-studywise-gray-400">
              {context.length}/{MAX_CONTEXT}
            </p>
          </div>
        ) : null}

        {shownError && (
          <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
            {shownError}
          </p>
        )}

        <div className="flex flex-col-reverse gap-3 sm:flex-row sm:items-center sm:justify-between">
          {!showContext ? (
            <button
              type="button"
              onClick={() => setShowContext(true)}
              disabled={isGenerating}
              className="inline-flex items-center gap-1.5 self-start text-sm text-studywise-gray-600 hover:text-studywise-gray-900 disabled:opacity-50"
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              Add context (optional)
            </button>
          ) : (
            <span />
          )}
          <Button onClick={handleGenerate} disabled={!items.length || isGenerating} className="gap-2">
            {isGenerating ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                Creating…
              </>
            ) : (
              <>
                Create course
                <ArrowRight className="h-4 w-4" aria-hidden="true" />
              </>
            )}
          </Button>
        </div>
      </section>

      {/* Continue studying / getting started */}
      <section aria-labelledby="recent-heading" className="mt-12">
        {coursesLoading ? (
          <>
            <h2 id="recent-heading" className="mb-4 text-sm font-medium text-studywise-gray-500">
              Continue studying
            </h2>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
              <CourseCardSkeleton />
              <CourseCardSkeleton />
              <CourseCardSkeleton />
            </div>
          </>
        ) : coursesError ? (
          <p className="text-sm text-studywise-gray-500">
            {coursesError}{' '}
            <button onClick={reload} className="text-primary underline underline-offset-2">
              Try again
            </button>
          </p>
        ) : courses.length > 0 ? (
          <>
            <div className="mb-4 flex items-baseline justify-between">
              <h2 id="recent-heading" className="text-sm font-medium text-studywise-gray-500">
                Continue studying
              </h2>
              <Link href="/library" className="text-sm text-primary hover:underline underline-offset-2">
                View all{courses.length > 3 ? ` (${courses.length})` : ''}
              </Link>
            </div>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {courses.slice(0, 3).map((c) => (
                <CourseCard key={c.id} course={c} />
              ))}
            </div>
          </>
        ) : (
          <>
            <h2 id="recent-heading" className="mb-4 text-sm font-medium text-studywise-gray-500">
              How it works
            </h2>
            <ol className="grid gap-4 sm:grid-cols-3">
              {[
                { icon: FileUp, title: 'Upload your notes', text: 'A PDF, Word doc or text file.' },
                { icon: BookOpen, title: 'Read by module', text: 'We split it into short, focused modules.' },
                { icon: ListChecks, title: 'Test yourself', text: 'Quiz each module and track your scores.' },
              ].map(({ icon: Icon, title, text }, i) => (
                <li key={title} className="rounded-xl border border-studywise-gray-200 bg-white p-5">
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-semibold text-studywise-gray-400">{i + 1}</span>
                    <Icon className="h-4 w-4 text-primary" aria-hidden="true" />
                  </div>
                  <p className="mt-3 font-medium text-studywise-gray-900">{title}</p>
                  <p className="mt-1 text-sm text-studywise-gray-500">{text}</p>
                </li>
              ))}
            </ol>
          </>
        )}
      </section>

      <GenerationLoadingOverlay
        open={!!generation && generation.kind === 'create'}
        run={generation}
        onCancel={cancelGeneration}
        onRetry={handleGenerate}
        onDismiss={dismissGeneration}
      />

      <Dialog open={preview.open} onOpenChange={(open) => setPreview((p) => ({ ...p, open }))}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle className="truncate pr-6">{previewFile?.name ?? 'Preview'}</DialogTitle>
          </DialogHeader>
          {preview.loading ? (
            <div className="flex items-center justify-center gap-2 py-16 text-sm text-studywise-gray-500">
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              Reading file…
            </div>
          ) : (
            <div className="max-h-[60vh] overflow-y-auto whitespace-pre-wrap text-sm leading-relaxed text-studywise-gray-700">
              {preview.text.slice(0, PREVIEW_CHARS)}
              {preview.text.length > PREVIEW_CHARS && (
                <p className="mt-4 text-xs text-studywise-gray-400">
                  Showing the first {PREVIEW_CHARS.toLocaleString()} of {preview.text.length.toLocaleString()} characters.
                </p>
              )}
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
