import { create } from 'zustand';
import { devtools } from 'zustand/middleware';
import { ApiService } from '../services/apiService';
import { queryClient } from '../lib/queryClient';
import { applyCourseChange, queryKeys, refreshCourse, type ModuleLength } from '../lib/queries';
import type { CourseProgress } from '../lib/realtime';

interface CourseBundle {
  course: Course;
  modules: Module[];
}

async function fetchModules(courseId: string): Promise<Module[]> {
  const response = await ApiService.get(`/api/courses/${courseId}/modules`);
  if (!response.ok) throw new Error('Failed to load modules');
  return response.json();
}

/** Course and modules in parallel */
async function fetchCourseBundle(courseId: string): Promise<CourseBundle> {
  const [course, modules] = await Promise.all([ApiService.fetchCourse(courseId), fetchModules(courseId)]);
  return { course, modules };
}

export interface Module {
  id: string;
  course_id: string;
  title: string;
  content: string;
  module_order: number;
  word_count?: number;
  estimated_read_time?: number;
  created_at: string;
  updated_at: string;
  /** Clean Markdown for reading (AI-formatted, or tidied while that is pending) */
  display_content?: string;
  formatted_content?: string | null;
  study_content?: string | null;
  key_points?: string[] | null;
  format_status?: 'pending' | 'done' | 'failed' | null;
}

export interface CourseExamPatternSection {
  name: string;
  questionType: string;
  count: number;
  marksEach?: number;
  instruction?: string;
  styleExample?: string;
}

export interface CourseExamPattern {
  totalQuestions: number;
  totalMarks?: number;
  durationMinutes?: number;
  sections: CourseExamPatternSection[];
  difficultyMix?: { easy?: number; medium?: number; hard?: number };
  topics: Array<{ name: string; weight?: number }>;
  questionTemplates?: Array<{
    question: string;
    section?: string;
    topic?: string;
    questionType?: 'multiple-choice' | 'true-false';
    marks?: number;
    vary?: string;
  }>;
  originalQuestions?: string[];
  styleNotes?: string;
  generatedNotes?: boolean;
}

export interface Course {
  id: string;
  user_id: string;
  title: string;
  description?: string;
  source_filename: string;
  source_file_type: 'pdf' | 'docx' | 'txt' | 'md';
  source_content: string;
  user_context?: string;
  parsing_status: 'pending' | 'processing' | 'completed' | 'failed';
  parsing_error?: string;
  used_fallback: boolean;
  total_modules: number;
  created_at: string;
  updated_at: string;
  last_studied_at?: string;
  /** Set when the course was built from a past question paper */
  exam_pattern?: CourseExamPattern | null;
}

export interface RebuildOutcome {
  modulesBefore: number;
  modulesAfter: number;
  /** Test results deleted by the rebuild */
  resultsDeleted: number;
}

export type GenerationStage = 'reading' | 'ocr' | 'organizing';

export interface SourceProgress {
  stage: GenerationStage;
  /** Scanned pages being read by AI */
  ocr?: IngestProgress | null;
}

export type GenerationFileStatus = 'pending' | 'reading' | 'ocr' | 'ready' | 'organizing' | 'done' | 'failed';

/** One file in the "Creating your course" run */
export interface GenerationFile {
  name: string;
  /** A past question paper (sorted after notes) */
  pastPaper: boolean;
  status: GenerationFileStatus;
  /** Which step the file stopped at, when it failed */
  failedStage?: 'read' | 'ocr' | 'organize';
  /** Pages (paged files), words and headings found while reading */
  pages?: number;
  words?: number;
  headings?: number;
  /** Scanned pages: progress while reading, totals afterwards */
  ocr?: IngestProgress | null;
  /** Scanned pages that couldn't be read */
  ocrFailed?: number;
  /** What the organising step produced */
  modules?: number;
  /** Latest progress message from the server while this file is organised */
  progress?: CourseProgress | null;
  error?: string;
}

/** What the "Creating your course" overlay shows */
export interface GenerationRun {
  /** A new course, or a course being rebuilt */
  kind: 'create' | 'rebuild';
  startedAt: number;
  files: GenerationFile[];
  /** The file being processed (a source, for a rebuild) */
  current: number;
  status: 'running' | 'failed';
  error?: string;
  /** Ties the server's progress messages to the request */
  token: string | null;
  /** A rebuild reached the step that replaces the old modules */
  saving?: boolean;
}

/** The request in flight while reading files, so Cancel can stop it */
let generationAbort: AbortController | null = null;

function abortError(): Error {
  return new DOMException('Cancelled', 'AbortError');
}

function isAbortError(error: unknown): boolean {
  return !!error && typeof error === 'object' && (error as { name?: string }).name === 'AbortError';
}

function newToken(): string {
  return typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function countWords(text: string): number {
  return text.split(/\s+/).filter(Boolean).length;
}

export interface AddSourceOutcome {
  modulesAdded: number;
  totalModules: number;
  /** Pages that couldn't be read, if any */
  notice: string | null;
}

export interface RemoveSourceOutcome {
  modulesRemoved: number;
  resultsDeleted: number;
  totalModules: number;
}

export interface GenerateOptions {
  /** The upload is handwritten notes (uses the handwriting OCR models) */
  handwritten?: boolean;
  /** The upload is a past question paper: build AI study notes from its topics and follow its exam pattern */
  pastPaper?: boolean;
}

/** One picked file and what the student said it is */
export interface UploadItem extends GenerateOptions {
  file: File;
}

interface CourseState {
  // Current course being viewed
  currentCourse: Course | null;
  currentModule: Module | null;
  modules: Module[];
  
  // Loading states
  isGenerating: boolean;
  /** The current "Creating your course" run (drives the progress overlay) */
  generation: GenerationRun | null;
  /** Something the student should know about the last generated course (e.g. unreadable pages) */
  generationNotice: string | null;
  isLoadingCourse: boolean;
  generationError: string | null;
  
  // Actions
  setCurrentCourse: (course: Course | null) => void;
  setCurrentModule: (module: Module | null) => void;
  setModules: (modules: Module[]) => void;
  setGenerating: (isGenerating: boolean) => void;
  setGenerationError: (error: string | null) => void;
  /** A progress message from the server for the file being organised */
  updateGenerationProgress: (token: string, progress: CourseProgress) => void;
  /** Stop reading files (pages already read are kept for the next attempt) */
  cancelGeneration: () => void;
  /** Close the overlay after a failure, keeping the chosen files */
  dismissGeneration: () => void;
  
  // API actions
  generateCourse: (items: UploadItem[], context?: string) => Promise<Course>;
  clearGenerationNotice: () => void;
  loadCourse: (courseId: string) => Promise<void>;
  /** Re-fetch modules without a loading state (formatted text arriving) */
  refreshModules: (courseId: string) => Promise<void>;
  /** Fetch one module (its formatted version is ready) and swap it in */
  refreshModule: (courseId: string, moduleId: string) => Promise<void>;
  /** Rebuild the modules; `discardScores` confirms the course's test results may be deleted */
  retryCourse: (courseId: string, discardScores?: boolean) => Promise<Course>;
  /** Change the title and/or instructions */
  updateCourse: (courseId: string, changes: Parameters<typeof ApiService.updateCourse>[1]) => Promise<Course>;
  /** Rebuild the modules with the current instructions (deletes the course's test results) */
  rebuildCourse: (courseId: string, moduleLength: ModuleLength) => Promise<RebuildOutcome>;
  /** Add a file to a course as new modules after the existing ones (scores kept) */
  addSource: (courseId: string, file: File, options: GenerateOptions, onProgress: (p: SourceProgress) => void) => Promise<AddSourceOutcome>;
  /** Remove a source and its modules (deletes their module test results) */
  removeSource: (courseId: string, sourceId: string) => Promise<RemoveSourceOutcome>;
  selectModule: (moduleId: string) => void;
  
  // Computed
  getModuleByOrder: (order: number) => Module | undefined;
  getCurrentModuleIndex: () => number;
  hasNextModule: () => boolean;
  hasPreviousModule: () => boolean;
  
  // Reset
  reset: () => void;
}

export const useCourseStore = create<CourseState>()(
  devtools(
    (set, get) => ({
      currentCourse: null,
      currentModule: null,
      modules: [],
      isGenerating: false,
      generation: null,
      generationNotice: null,
      isLoadingCourse: false,
      generationError: null,

      clearGenerationNotice: () => set({ generationNotice: null }),

      setCurrentCourse: (course) => set({ currentCourse: course }),
      
      setCurrentModule: (module) => set({ currentModule: module }),
      
      setModules: (modules) => set({ modules }),
      
      setGenerating: (isGenerating) => set({ isGenerating }),
      
      setGenerationError: (error) => set({ generationError: error }),

      updateGenerationProgress: (token, progress) =>
        set((state) => {
          const generation = state.generation;
          if (!generation || generation.status !== 'running' || generation.token !== token) return {};
          if (progress.kind === 'source') {
            // A rebuild names its sources as it reaches them
            const files = [...generation.files];
            while (files.length < progress.total) files.push({ name: '', pastPaper: false, status: 'pending' });
            for (let i = 0; i < files.length; i++) {
              if (i !== progress.index && files[i]?.status === 'organizing') {
                files[i] = { ...files[i], status: 'done' };
              }
            }
            files[progress.index] = {
              name: progress.filename,
              pastPaper: progress.sourceKind === 'past_paper',
              status: 'organizing',
              progress: null,
            };
            return { generation: { ...generation, files, current: progress.index } };
          }
          if (progress.kind === 'sourceDone') {
            return {
              generation: {
                ...generation,
                files: generation.files.map((f, i) =>
                  i === progress.index ? { ...f, status: 'done', modules: progress.modules, progress: null } : f
                ),
              },
            };
          }
          if (progress.kind === 'saving') {
            return { generation: { ...generation, saving: true } };
          }
          return {
            generation: {
              ...generation,
              files: generation.files.map((f, i) => (i === generation.current ? { ...f, progress } : f)),
            },
          };
        }),

      cancelGeneration: () => {
        const generation = get().generation;
        const file = generation?.files[generation.current];
        // Once modules are being made the server finishes regardless, so only reading can be stopped
        if (!generation || generation.status !== 'running' || !file || (file.status !== 'reading' && file.status !== 'ocr')) return;
        generationAbort?.abort();
        generationAbort = null;
        set({ isGenerating: false, generation: null, generationError: null });
      },

      dismissGeneration: () => {
        if (get().isGenerating) return;
        set({ generation: null, generationError: null });
      },

      generateCourse: async (items: UploadItem[], context?: string) => {
        // Notes before past papers: the first file names the course
        const ordered = [...items].sort((a, b) => Number(!!a.pastPaper) - Number(!!b.pastPaper));
        const abort = new AbortController();
        generationAbort = abort;

        set({
          isGenerating: true,
          generationError: null,
          generationNotice: null,
          generation: {
            kind: 'create',
            startedAt: Date.now(),
            files: ordered.map((item) => ({ name: item.file.name, pastPaper: !!item.pastPaper, status: 'pending' })),
            current: 0,
            status: 'running',
            token: null,
          },
        });

        const patchFile = (index: number, patch: Partial<GenerationFile>, run: Partial<GenerationRun> = {}) =>
          set((state) => {
            const generation = state.generation;
            if (!generation) return {};
            return {
              generation: {
                ...generation,
                ...run,
                files: generation.files.map((f, i) => (i === index ? { ...f, ...patch } : f)),
              },
            };
          });

        try {
          // Read every file before creating anything, so a bad file leaves no half-built course.
          // PDFs and photos are split into pages; scanned pages are read by AI.
          const notices: string[] = [];
          const read: Array<UploadItem & { processed: ProcessedDocument }> = [];
          for (let i = 0; i < ordered.length; i++) {
            const item = ordered[i];
            if (abort.signal.aborted) throw abortError();
            patchFile(i, { status: 'reading', progress: null }, { current: i, token: null });
            const { processed, notice, stats } = await extractFileContent(item.file, item, {
              signal: abort.signal,
              onOcrStart: (progress) => patchFile(i, { status: 'ocr', ocr: progress, pages: progress.total }),
              onOcrProgress: (progress) => patchFile(i, { status: 'ocr', ocr: progress, pages: progress.total }),
            });
            if (notice) notices.push(ordered.length > 1 ? `${item.file.name}: ${notice}` : notice);
            patchFile(i, {
              status: 'ready',
              pages: stats.pages,
              words: countWords(processed.text),
              headings: processed.headings.length,
              ocr: stats.ocr ?? null,
              ocrFailed: stats.ocrFailed ?? 0,
            });
            read.push({ ...item, processed });
          }

          const payload = ({ file, processed, pastPaper }: (typeof read)[number], progressId: string) => ({
            filename: file.name,
            content: processed.text,
            fileType: getFileType(file.name),
            detectedHeadings: processed.headings,
            headingDetectionMethod: processed.detectionMethod,
            sourceKind: (pastPaper ? 'past_paper' : 'notes') as 'past_paper' | 'notes',
            progressId,
          });

          // Cancel can land while the last file is still being processed locally
          if (abort.signal.aborted) throw abortError();

          const [first, ...rest] = read;
          const firstToken = newToken();
          patchFile(0, { status: 'organizing', progress: null }, { current: 0, token: firstToken });
          let course = await ApiService.generateCourse({ ...payload(first, firstToken), userContext: context || '' });
          patchFile(0, {
            status: 'done',
            modules: typeof course.total_modules === 'number' ? course.total_modules : undefined,
            progress: null,
          });

          // The others are added as further sources, in order
          for (let i = 1; i < read.length; i++) {
            const item = read[i];
            const token = newToken();
            patchFile(i, { status: 'organizing', progress: null }, { current: i, token });
            try {
              const result = await ApiService.addCourseSource(course.id, payload(item, token));
              if (result?.course) course = result.course;
              patchFile(i, {
                status: 'done',
                modules: typeof result?.outcome?.modulesAdded === 'number' ? result.outcome.modulesAdded : undefined,
                progress: null,
              });
            } catch (error) {
              const message = error instanceof Error ? error.message : 'unknown error';
              notices.push(`${item.file.name} was not added (${message}). Add it from course settings.`);
              patchFile(i, { status: 'failed', failedStage: 'organize', error: message, progress: null });
            }
          }

          generationAbort = null;
          set({ currentCourse: course, isGenerating: false, generation: null, generationNotice: notices.join(' ') || null });
          refreshCourse(); // the library and scores now include it
          return course;
        } catch (error) {
          generationAbort = null;
          if (isAbortError(error) || abort.signal.aborted) {
            set({ isGenerating: false, generation: null });
            throw error;
          }
          const errorMessage = error instanceof Error ? error.message : 'Unknown error';
          set((state) => {
            const generation = state.generation;
            if (!generation) return { generationError: errorMessage, isGenerating: false };
            const current = generation.files[generation.current];
            const failedStage = current?.status === 'ocr' ? 'ocr' : current?.status === 'organizing' ? 'organize' : 'read';
            return {
              isGenerating: false,
              generationError: errorMessage,
              generation: {
                ...generation,
                status: 'failed',
                error: errorMessage,
                files: generation.files.map((f, i) =>
                  i === generation.current ? { ...f, status: 'failed', failedStage, error: errorMessage } : f
                ),
              },
            };
          });
          throw error;
        }
      },

      loadCourse: async (courseId: string) => {
        // A course opened before shows at once from the cache, then refreshes
        // in the background (module text is the largest download in the app)
        const key = queryKeys.course(courseId);
        const cached = queryClient.getQueryData<CourseBundle>(key);
        const show = ({ course, modules }: CourseBundle) => {
          const { currentModule } = get();
          set({
            currentCourse: course,
            modules,
            // Keep the open module on a background refresh
            currentModule: modules.find((m) => m.id === currentModule?.id) ?? modules[0] ?? null,
            isLoadingCourse: false,
          });
        };
        if (cached) show(cached);
        else set({ isLoadingCourse: true });

        try {
          // Returns the cached copy without a request while it is fresh (30 s)
          const fresh = await queryClient.fetchQuery({ queryKey: key, queryFn: () => fetchCourseBundle(courseId) });
          // A background refresh only replaces the course if the user is still on it
          if (!cached || (fresh !== cached && get().currentCourse?.id === courseId)) show(fresh);
        } catch (error) {
          set({ isLoadingCourse: false });
          // Offline or a weak connection: keep showing the cached copy
          if (!cached) throw error;
        }
      },

      refreshModules: async (courseId: string) => {
        // Silent: picks up formatted text while the course is open
        let modules: Module[];
        try {
          modules = await fetchModules(courseId);
        } catch {
          return;
        }
        queryClient.setQueryData<CourseBundle>(queryKeys.course(courseId), (old) => (old ? { ...old, modules } : old));
        if (get().currentCourse?.id === courseId) set({ modules });
      },

      refreshModule: async (courseId: string, moduleId: string) => {
        const response = await ApiService.get(`/api/courses/${courseId}/modules?module=${encodeURIComponent(moduleId)}`);
        if (!response.ok) return;
        const [fresh]: Module[] = await response.json();
        if (!fresh) return;
        const swap = (list: Module[]) => list.map((m) => (m.id === fresh.id ? fresh : m));
        queryClient.setQueryData<CourseBundle>(queryKeys.course(courseId), (old) => (old ? { ...old, modules: swap(old.modules) } : old));
        if (get().currentCourse?.id === courseId) set({ modules: swap(get().modules) });
      },

      retryCourse: async (courseId: string, discardScores = false) => {
        const token = newToken();
        set({
          isGenerating: true,
          generationError: null,
          generation: { kind: 'rebuild', startedAt: Date.now(), files: [], current: 0, status: 'running', token, saving: false },
        });
        try {
          const course = await ApiService.retryCourseGeneration(courseId, discardScores, token);
          await showRebuilt(courseId, course);
          set({ generation: null });
          return course;
        } catch (error) {
          const message = error instanceof Error ? error.message : 'Unknown error';
          set((state) => ({
            isGenerating: false,
            generationError: message,
            generation: state.generation ? { ...state.generation, status: 'failed', error: message } : null,
          }));
          throw error;
        }
      },

      updateCourse: async (courseId, changes) => {
        const course: Course = await ApiService.updateCourse(courseId, changes);
        applyCourseChange(course);
        if (get().currentCourse?.id === courseId) set({ currentCourse: { ...get().currentCourse!, ...course } });
        return course;
      },

      rebuildCourse: async (courseId, moduleLength) => {
        const token = newToken();
        set({
          isGenerating: true,
          generationError: null,
          generation: { kind: 'rebuild', startedAt: Date.now(), files: [], current: 0, status: 'running', token, saving: false },
        });
        try {
          const { course, outcome } = await ApiService.rebuildCourse(courseId, moduleLength, token);
          await showRebuilt(courseId, course);
          set({ generation: null });
          return outcome as RebuildOutcome;
        } catch (error) {
          const message = error instanceof Error ? error.message : 'Unknown error';
          set((state) => ({
            isGenerating: false,
            generationError: message,
            generation: state.generation ? { ...state.generation, status: 'failed', error: message } : null,
          }));
          throw error;
        }
      },

      addSource: async (courseId, file, options, onProgress) => {
        onProgress({ stage: 'reading' });
        const { processed, notice } = await extractFileContent(file, options, {
          onOcrStart: (ocr) => onProgress({ stage: 'ocr', ocr }),
          onOcrProgress: (ocr) => onProgress({ stage: 'ocr', ocr }),
        });
        onProgress({ stage: 'organizing' });
        const { course, outcome } = await ApiService.addCourseSource(courseId, {
          filename: file.name,
          fileType: getFileType(file.name),
          content: processed.text,
          detectedHeadings: processed.headings,
          headingDetectionMethod: processed.detectionMethod,
          sourceKind: options.pastPaper ? 'past_paper' : 'notes',
        });
        await showChanged(courseId, course);
        return { modulesAdded: outcome.modulesAdded, totalModules: outcome.totalModules, notice };
      },

      removeSource: async (courseId, sourceId) => {
        const { course, outcome } = await ApiService.removeCourseSource(courseId, sourceId);
        await showChanged(courseId, course);
        return outcome as RemoveSourceOutcome;
      },

      selectModule: (moduleId: string) => {
        const { modules } = get();
        const module = modules.find(m => m.id === moduleId);
        if (module) {
          set({ currentModule: module });
        }
      },

      getModuleByOrder: (order: number) => {
        const { modules } = get();
        return modules.find(m => m.module_order === order);
      },

      getCurrentModuleIndex: () => {
        const { currentModule, modules } = get();
        if (!currentModule) return -1;
        return modules.findIndex(m => m.id === currentModule.id);
      },

      hasNextModule: () => {
        const { getCurrentModuleIndex, modules } = get();
        const index = getCurrentModuleIndex();
        return index >= 0 && index < modules.length - 1;
      },

      hasPreviousModule: () => {
        const { getCurrentModuleIndex } = get();
        return getCurrentModuleIndex() > 0;
      },

      reset: () => set({
        currentCourse: null,
        currentModule: null,
        modules: [],
        isGenerating: false,
        generation: null,
        generationNotice: null,
        isLoadingCourse: false,
        generationError: null,
      }),
    }),
    { name: 'CourseStore' }
  )
);

/** After a rebuild the old modules are gone: fetch and show the new ones */
async function showRebuilt(courseId: string, course: Course) {
  refreshCourse(courseId);
  const onCourse = () => {
    const open = useCourseStore.getState().currentCourse;
    return !open || open.id === courseId;
  };
  try {
    const modules = await fetchModules(courseId);
    queryClient.setQueryData<CourseBundle>(queryKeys.course(courseId), { course, modules });
    useCourseStore.setState(
      onCourse() ? { currentCourse: course, modules, currentModule: modules[0] ?? null, isGenerating: false } : { isGenerating: false }
    );
  } catch {
    // The rebuild itself worked; load the course again normally
    useCourseStore.setState({ isGenerating: false });
    if (onCourse()) void useCourseStore.getState().loadCourse(courseId).catch(() => {});
  }
}

/**
 * Show a course after modules were added or removed. The open module stays
 * open if it still exists.
 */
async function showChanged(courseId: string, course: Course) {
  applyCourseChange(course);
  refreshCourse(courseId);
  try {
    const modules = await fetchModules(courseId);
    queryClient.setQueryData<CourseBundle>(queryKeys.course(courseId), { course, modules });
    const { currentCourse, currentModule } = useCourseStore.getState();
    if (!currentCourse || currentCourse.id === courseId) {
      useCourseStore.setState({
        currentCourse: course,
        modules,
        currentModule: modules.find((m) => m.id === currentModule?.id) ?? modules[0] ?? null,
      });
    }
  } catch {
    // The change itself worked; load the course again normally
    void useCourseStore.getState().loadCourse(courseId).catch(() => {});
  }
}

// Helper functions

// Use DocumentProcessor for all extraction — it returns text + detected headings
import { DocumentProcessor, ProcessedDocument } from '../utils/documentProcessor';

import { prepareDocument, joinTextPages, isImageFile } from '../utils/pageExtractor';
import { ingestDocument, type IngestProgress, type IngestResult } from '../services/ingestService';

function withHeadings(text: string): ProcessedDocument {
  if (!text.trim()) throw new Error('No text could be found in this file.');
  const { headings, method } = DocumentProcessor.extractHeadingsFromText(text);
  return { text, headings, detectionMethod: method };
}

function ingestNotice(result: IngestResult): string | null {
  const parts: string[] = [];
  if (result.failedPages.length) {
    const list = result.failedPages.slice(0, 8).join(', ') + (result.failedPages.length > 8 ? '…' : '');
    parts.push(
      `${result.failedPages.length} page${result.failedPages.length === 1 ? '' : 's'} couldn't be read and ${result.failedPages.length === 1 ? 'was' : 'were'} left out (page ${list}).`
    );
  }
  if (result.illegible > 0) {
    parts.push(`${result.illegible} unreadable part${result.illegible === 1 ? ' is' : 's are'} marked "…" in the text.`);
  }
  return parts.length ? parts.join(' ') : null;
}

interface ExtractedFile {
  processed: ProcessedDocument;
  notice: string | null;
  stats: {
    /** Paged documents (PDF, photos) */
    pages?: number;
    /** Scanned pages read, when there were any */
    ocr?: IngestProgress | null;
    ocrFailed?: number;
  };
}

async function extractFileContent(
  file: File,
  options: GenerateOptions,
  hooks: {
    signal?: AbortSignal;
    onOcrStart: (p: IngestProgress) => void;
    onOcrProgress: (p: IngestProgress) => void;
  }
): Promise<ExtractedFile> {
  const paged = isImageFile(file) || file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf');
  if (!paged) {
    if (hooks.signal?.aborted) throw abortError();
    const result = await DocumentProcessor.processFile(file);
    if (!result) throw new Error('Failed to extract file content');
    return { processed: result, notice: null, stats: {} };
  }

  const doc = await prepareDocument([file]);
  try {
    if (doc.imagePages.length === 0) {
      // Every page has a text layer: no AI reading needed
      return { processed: withHeadings(joinTextPages(doc)), notice: null, stats: { pages: doc.totalPages } };
    }
    const start: IngestProgress = {
      total: doc.totalPages,
      done: doc.totalPages - doc.imagePages.length,
      ocrTotal: doc.imagePages.length,
      ocrDone: 0,
      failed: 0,
    };
    hooks.onOcrStart(start);
    if (hooks.signal?.aborted) throw abortError();
    let ocr: IngestProgress = start;
    const result = await ingestDocument(doc, {
      handwritten: options.handwritten,
      signal: hooks.signal,
      onProgress: (progress) => {
        ocr = progress;
        hooks.onOcrProgress(progress);
      },
    });
    return {
      processed: withHeadings(result.text),
      notice: ingestNotice(result),
      stats: { pages: doc.totalPages, ocr, ocrFailed: result.failedPages.length },
    };
  } finally {
    doc.close();
  }
}

function getFileType(filename: string): 'pdf' | 'docx' | 'txt' | 'md' | 'image' {
  const ext = filename.split('.').pop()?.toLowerCase();
  if (ext === 'pdf') return 'pdf';
  if (['jpg', 'jpeg', 'png', 'webp'].includes(ext ?? '')) return 'image';
  if (ext === 'docx') return 'docx';
  if (ext === 'md' || ext === 'markdown') return 'md';
  return 'txt';
}
