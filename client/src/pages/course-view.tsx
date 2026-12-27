import { useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useParams, useSearch } from 'wouter';
import { AlertTriangle, ChevronLeft, Loader2, Menu, Settings2 } from 'lucide-react';
import { useCourseStore } from '../stores/useCourseStore';
import { ModuleSidebar, type ModuleScore } from '../components/course/ModuleSidebar';
import { ModuleContent } from '../components/course/ModuleContent';
import { CourseSettingsSheet } from '../components/course/CourseSettingsSheet';
import type { RebuildOutcome } from '../stores/useCourseStore';
import { Button } from '../components/ui/button';
import { Skeleton } from '../components/ui/skeleton';
import { Sheet, SheetContent, SheetTitle } from '../components/ui/sheet';
import { useModulePerformance, useCourseSettings } from '@/lib/queries';
import { useLiveUpdates } from '@/lib/realtime';
import { GenerationLoadingOverlay } from '@/components/dashboard/GenerationLoadingOverlay';
import { useToast } from '@/hooks/use-toast';

export default function CourseView() {
  const { courseId } = useParams<{ courseId: string }>();
  const search = useSearch();
  const [, setLocation] = useLocation();
  const { toast } = useToast();
  const { currentCourse, modules, isLoadingCourse, isGenerating, generation, loadCourse, refreshModules, refreshModule, retryCourse, cancelGeneration, dismissGeneration } = useCourseStore();

  const [loadFailed, setLoadFailed] = useState(false);
  const [navOpen, setNavOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const contentRef = useRef<HTMLDivElement>(null);

  // The settings panel's data is shared with the settings sheet; it also
  // reports past-paper topics no module covers yet
  const settings = useCourseSettings(courseId, true);
  const paperGaps = settings.data?.paper_gaps ?? [];

  // Scores are a nice-to-have; the course still works without them
  const perfQuery = useModulePerformance(courseId);
  const scores = useMemo<Record<string, ModuleScore>>(
    () =>
      Object.fromEntries(
        (perfQuery.data ?? []).map((r: any) => [
          r.module_id,
          { attempts: Number(r.total_attempts) || 0, average: Number(r.average_score) || 0 },
        ])
      ),
    [perfQuery.data]
  );

  const load = () => {
    if (!courseId) return;
    setLoadFailed(false);
    loadCourse(courseId).catch(() => setLoadFailed(true));
  };

  useEffect(load, [courseId]);

  // The selected module lives in the URL (?module=<id>) so refresh and Back work.
  const requestedId = new URLSearchParams(search).get('module');
  const courseReady = !!currentCourse && currentCourse.id === courseId; // ignore a previously viewed course
  const current = courseReady ? modules.find((m) => m.id === requestedId) ?? modules[0] : undefined;
  const currentIndex = current ? modules.findIndex((m) => m.id === current.id) : -1;

  // Modules are formatted in the background after a course is created (or first
  // opened). A live update says when each one is ready, and only that module is
  // fetched. Without live updates, check every 5 s; with them, every 30 s as a
  // safety net. Either way, for up to 3 minutes.
  const formatting = courseReady && modules.some((m) => m.format_status === 'pending');
  const live = useLiveUpdates(formatting, (e) => {
    if (!courseId) return;
    if (e.type === 'module_formatted' && e.courseId === courseId) refreshModule(courseId, e.moduleId).catch(() => {});
    // (Re)connected: catch up on anything finished while not listening
    if (e.type === 'connected') refreshModules(courseId).catch(() => {});
  });
  useEffect(() => {
    if (!formatting || !courseId) return;
    const every = live ? 30_000 : 5000;
    const limit = (3 * 60_000) / every;
    let polls = 0;
    const timer = setInterval(() => {
      if (++polls > limit) return clearInterval(timer);
      refreshModules(courseId).catch(() => {});
    }, every);
    return () => clearInterval(timer);
  }, [formatting, courseId, live]);

  // Start each module at the top
  useEffect(() => {
    contentRef.current?.scrollTo({ top: 0 });
  }, [current?.id]);

  const goToModule = (moduleId: string) => {
    setNavOpen(false);
    setLocation(`/courses/${courseId}?module=${moduleId}`);
  };

  const openSettings = () => {
    setNavOpen(false);
    setSettingsOpen(true);
  };

  // The old modules are gone: start at the first new one
  const afterRebuild = (_outcome: RebuildOutcome) => {
    setSettingsOpen(false);
    setLocation(`/courses/${courseId}`, { replace: true });
  };

  const takeExam = () => {
    setNavOpen(false);
    setLocation(`/courses/${courseId}/exam`);
  };

  const rebuildModules = async () => {
    if (!courseId) return;
    try {
      await retryCourse(courseId);
      setLocation(`/courses/${courseId}`, { replace: true }); // old module ids no longer exist
      toast({ title: 'Modules rebuilt' });
    } catch (err) {
      toast({
        title: 'Could not rebuild modules',
        description: err instanceof Error ? err.message : 'Please try again in a minute.',
        variant: 'destructive',
      });
    }
  };

  // The library's "Split into modules" opens the settings here (?settings=open),
  // where the rebuild and its warning live
  const settingsRequested = new URLSearchParams(search).get('settings') === 'open';
  useEffect(() => {
    if (!settingsRequested || !courseReady) return;
    setSettingsOpen(true);
    setLocation(`/courses/${courseId}`, { replace: true });
  }, [settingsRequested, courseReady]);

  // A rebuild shows the shared progress overlay; close the settings panel behind it
  useEffect(() => {
    if (generation?.kind === 'rebuild') {
      setSettingsOpen(false);
      setNavOpen(false);
    }
  }, [generation?.kind]);

  if (loadFailed) {
    return (
      <div className="flex min-h-[100dvh] items-center justify-center p-6">
        <div className="max-w-sm text-center">
          <h1 className="text-lg font-semibold text-studywise-gray-900">Couldn't open this course</h1>
          <p className="mt-1 text-sm text-studywise-gray-500">It may have been deleted, or the connection dropped.</p>
          <div className="mt-6 flex justify-center gap-3">
            <Button variant="outline" onClick={() => setLocation('/library')}>Back to library</Button>
            <Button onClick={load}>Try again</Button>
          </div>
        </div>
      </div>
    );
  }

  if (isLoadingCourse || !courseReady) return <CourseSkeleton />;

  if (!current) {
    return (
      <div className="flex min-h-[100dvh] items-center justify-center p-6 text-center">
        <div>
          <p className="text-studywise-gray-700">This course has no modules yet.</p>
          <Button onClick={rebuildModules} disabled={isGenerating} className="mt-4 gap-2">
            {isGenerating && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
            Build modules
          </Button>
        </div>
        <GenerationLoadingOverlay
          open={generation?.kind === 'rebuild'}
          run={generation}
          onCancel={cancelGeneration}
          onDismiss={dismissGeneration}
        />
      </div>
    );
  }

  const sidebar = (
    <ModuleSidebar
      course={currentCourse!}
      modules={modules}
      currentModuleId={current.id}
      scores={scores}
      onSelect={goToModule}
      onTakeExam={takeExam}
      onOpenSettings={openSettings}
    />
  );

  return (
    <div className="flex h-[100dvh] bg-studywise-gray-50">
      {/* Desktop: fixed module column */}
      <aside className="hidden w-80 flex-shrink-0 border-r border-studywise-gray-200 lg:block">{sidebar}</aside>

      {/* Mobile: modules in a slide-out sheet */}
      <Sheet open={navOpen} onOpenChange={setNavOpen}>
        <SheetContent side="left" className="w-[85vw] max-w-sm p-0">
          <SheetTitle className="sr-only">Modules</SheetTitle>
          {sidebar}
        </SheetContent>
      </Sheet>

      <div ref={contentRef} className="flex-1 overflow-y-auto">
        {/* Mobile top bar */}
        <div className="sticky top-0 z-10 flex items-center gap-2 border-b border-studywise-gray-200 bg-white/95 px-3 py-2 backdrop-blur lg:hidden">
          <Button variant="ghost" size="icon" onClick={() => setLocation('/library')} aria-label="Back to library" className="h-9 w-9">
            <ChevronLeft className="h-5 w-5" />
          </Button>
          <p className="min-w-0 flex-1 truncate text-sm font-medium text-studywise-gray-900">{currentCourse!.title}</p>
          <Button variant="outline" size="sm" onClick={() => setNavOpen(true)} className="gap-1.5">
            <Menu className="h-4 w-4" aria-hidden="true" />
            {currentIndex + 1}/{modules.length}
          </Button>
          <Button variant="ghost" size="icon" onClick={openSettings} aria-label="Course settings" className="h-9 w-9">
            <Settings2 className="h-5 w-5" />
          </Button>
        </div>

        {currentCourse!.used_fallback && (
          <div className="border-b border-amber-200 bg-amber-50 px-5 py-3">
            <div className="mx-auto flex max-w-3xl flex-col gap-2 text-sm sm:flex-row sm:items-center sm:justify-between">
              <p className="flex items-start gap-2 text-amber-900">
                <AlertTriangle className="mt-0.5 h-4 w-4 flex-shrink-0" aria-hidden="true" />
                This course was saved as a single module. Splitting it gives you shorter sections and more focused tests.
              </p>
              <Button
                size="sm"
                variant="outline"
                onClick={openSettings}
                disabled={isGenerating}
                className="flex-shrink-0 gap-2 border-amber-300 bg-white text-amber-900 hover:bg-amber-100"
              >
                {isGenerating && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
                {isGenerating ? 'Splitting…' : 'Split into modules'}
              </Button>
            </div>
          </div>
        )}
        {currentCourse!.exam_pattern && (
          <div className="border-b border-blue-200 bg-blue-50 px-5 py-3">
            <div className="mx-auto max-w-3xl">
              <p className="flex items-start gap-2 text-sm text-blue-900">
                <AlertTriangle className="mt-0.5 h-4 w-4 flex-shrink-0" aria-hidden="true" />
                <span>
                  {currentCourse!.exam_pattern.generatedNotes
                    ? "This course was built from a past question paper. Its study notes are AI-written from the paper's topics, and your tests follow the paper's format with new questions. Check facts against your textbook."
                    : "Your exams follow a past paper's format, and modules it stresses get more questions. All questions come from your own material."}
                </span>
              </p>
            </div>
          </div>
        )}
        {paperGaps.length > 0 && (
          <div className="border-b border-amber-200 bg-amber-50 px-5 py-3">
            <div className="mx-auto max-w-3xl">
              <p className="flex items-start gap-2 text-sm text-amber-900">
                <AlertTriangle className="mt-0.5 h-4 w-4 flex-shrink-0" aria-hidden="true" />
                <span>
                  No module covers these past-paper topics yet: {paperGaps.join(', ')}. Add notes on them under
                  Settings → Sources to study and test them.
                </span>
              </p>
            </div>
          </div>
        )}

        <ModuleContent
          module={current}
          moduleIndex={currentIndex}
          totalModules={modules.length}
          score={scores[current.id]}
          onPrevious={() => currentIndex > 0 && goToModule(modules[currentIndex - 1].id)}
          onNext={() => currentIndex < modules.length - 1 && goToModule(modules[currentIndex + 1].id)}
          onTakeTest={() => setLocation(`/courses/${courseId}/modules/${current.id}/test`)}
          onTakeExam={takeExam}
        />
      </div>

      <CourseSettingsSheet course={currentCourse!} open={settingsOpen} onOpenChange={setSettingsOpen} onRebuilt={afterRebuild} />

      <GenerationLoadingOverlay
        open={generation?.kind === 'rebuild'}
        run={generation}
        onCancel={cancelGeneration}
        onDismiss={dismissGeneration}
      />
    </div>
  );
}

function CourseSkeleton() {
  return (
    <div className="flex h-[100dvh] bg-studywise-gray-50" aria-busy="true" aria-label="Loading course">
      <aside className="hidden w-80 flex-shrink-0 border-r border-studywise-gray-200 bg-white p-4 lg:block">
        <Skeleton className="h-4 w-16" />
        <Skeleton className="mt-4 h-5 w-3/4" />
        <Skeleton className="mt-2 h-4 w-1/3" />
        <div className="mt-8 space-y-4">
          {[0, 1, 2, 3, 4].map((i) => (
            <Skeleton key={i} className="h-4 w-5/6" />
          ))}
        </div>
      </aside>
      <div className="flex-1 px-5 py-10 sm:px-8">
        <div className="mx-auto max-w-3xl">
          <Skeleton className="h-4 w-32" />
          <Skeleton className="mt-3 h-8 w-2/3" />
          <div className="mt-10 space-y-3">
            {[100, 95, 98, 80, 100, 92, 60].map((w, i) => (
              <Skeleton key={i} className="h-4" style={{ width: `${w}%` }} />
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
