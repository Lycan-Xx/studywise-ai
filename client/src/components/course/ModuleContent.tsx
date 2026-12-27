import { useEffect, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import { ApiService } from '../../services/apiService';
import { ComplexStructures } from './ComplexStructures';
import { MathText } from '@/components/MathText';
import remarkGfm from 'remark-gfm';
import { remarkMathPlugins, rehypeMathPlugins } from '@/lib/math';
import { Button } from '../ui/button';
import { ChevronLeft, ChevronRight, GraduationCap, Lightbulb, Loader2, PlayCircle } from 'lucide-react';
import type { Module } from '../../stores/useCourseStore';
import type { ModuleScore } from './ModuleSidebar';
import { scoreTone } from '@/lib/format';

const normaliseTitle = (s: string) => s.replace(/^#+\s*/, '').replace(/[*_:]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();

/** Modules usually start with their own heading, which is already shown as the page title */
function withoutLeadingTitle(text: string, title: string): string {
  const trimmed = text.replace(/^\s+/, '');
  const firstBreak = trimmed.indexOf('\n');
  const firstLine = firstBreak === -1 ? trimmed : trimmed.slice(0, firstBreak);
  return normaliseTitle(firstLine) === normaliseTitle(title) && firstLine.length < 160
    ? trimmed.slice(firstLine.length).replace(/^\s+/, '')
    : text;
}

interface ModuleContentProps {
  module: Module;
  moduleIndex: number;
  totalModules: number;
  score?: ModuleScore;
  onPrevious: () => void;
  onNext: () => void;
  onTakeTest: () => void;
  onTakeExam: () => void;
}

export function ModuleContent({
  module,
  moduleIndex,
  totalModules,
  score,
  onPrevious,
  onNext,
  onTakeTest,
  onTakeExam,
}: ModuleContentProps) {
  const isFirst = moduleIndex === 0;
  const isLast = moduleIndex === totalModules - 1;
  const tested = !!score && score.attempts > 0;
  // The simpler explanation is the default reading view. Each module starts
  // there; if it has never been simplified, it is written on first open.
  const [study, setStudy] = useState<{ id: string; on: boolean; text?: string; busy?: boolean; error?: string }>({ id: module.id, on: true });
  // State belongs to one module; another module starts on the simplified view
  const view = study.id === module.id ? study : { id: module.id, on: true };
  const studyText = view.text ?? module.study_content;
  const openStudy = async () => {
    const id = module.id;
    if (studyText) return setStudy({ id, on: true, text: studyText });
    setStudy({ id, on: true, busy: true });
    // Ignore a reply that arrives after the student moved to another module
    const finish = (next: { text?: string; error?: string }) =>
      setStudy((s) => (s.id === id ? { ...s, busy: false, ...next } : s));
    try {
      finish({ text: await ApiService.getStudyView((module as any).course_id, id) });
    } catch (err) {
      finish({ error: err instanceof Error ? err.message : 'Could not simplify this module.' });
    }
  };
  const autoRequested = useRef<string | null>(null);
  useEffect(() => {
    if (module.study_content || autoRequested.current === module.id) return;
    autoRequested.current = module.id;
    void openStudy();
    // Only when the open module changes; openStudy uses the current module
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [module.id, module.study_content]);
  // Formatted Markdown when ready; a tidied version of the raw text until then
  const original = withoutLeadingTitle(module.formatted_content || module.display_content || module.content || '', module.title);
  const text = view.on && studyText ? studyText : original;
  const keyPoints = Array.isArray(module.key_points) ? module.key_points : [];

  return (
    <article className="mx-auto max-w-3xl px-5 py-8 sm:px-8 sm:py-10">
      <p className="text-sm text-studywise-gray-500">
        Module {moduleIndex + 1} of {totalModules}
        {module.estimated_read_time ? ` · ${module.estimated_read_time} min read` : ''}
      </p>

      <h1 className="mt-2 mb-8 text-2xl font-bold leading-tight text-studywise-gray-900 sm:text-3xl">
        {module.title}
      </h1>

      {module.format_status === 'pending' && (
        <p className="-mt-5 mb-6 flex items-center gap-2 text-sm text-studywise-gray-500" aria-live="polite">
          <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
          Tidying up this module for easier reading…
        </p>
      )}

      {keyPoints.length > 0 && (
        <aside className="mb-8 rounded-xl border border-primary/20 bg-primary/5 p-5" aria-label="Key points">
          <h2 className="mb-3 flex items-center gap-2 text-sm font-semibold uppercase tracking-wide text-primary">
            <Lightbulb className="h-4 w-4" aria-hidden="true" />
            Key points
          </h2>
          <ul className="space-y-2 text-studywise-gray-800">
            {keyPoints.map((point, i) => (
              <li key={i} className="flex gap-2.5 leading-relaxed">
                <span className="mt-2 h-1.5 w-1.5 flex-shrink-0 rounded-full bg-primary" aria-hidden="true" />
                <span><MathText>{point}</MathText></span>
              </li>
            ))}
          </ul>
        </aside>
      )}

      <div className="mb-6 flex flex-wrap gap-2" role="group" aria-label="Reading view">
        <Button size="sm" variant={view.on ? 'outline' : 'default'} aria-pressed={!view.on} onClick={() => setStudy({ ...view, on: false })}>
          Original notes
        </Button>
        <Button size="sm" variant={view.on ? 'default' : 'outline'} aria-pressed={view.on} disabled={view.busy || (!studyText && !view.error)} onClick={openStudy}>
          {view.busy && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
          Simplified explanation
        </Button>
      </div>
      {view.on && (
        <p className="mb-4 text-xs text-studywise-gray-500" aria-live="polite">
          {view.error
            ? `Couldn't simplify this module: ${view.error} Showing the original notes instead.`
            : view.busy || !studyText
            ? 'Writing a simpler explanation with everyday examples. You can read the original notes below in the meantime.'
            : 'Simplified explanation. Check anything important against the original notes.'}
        </p>
      )}

      <div className="mb-12">
        <ReactMarkdown
          remarkPlugins={[remarkGfm, ...remarkMathPlugins]}
          rehypePlugins={rehypeMathPlugins}
          components={{
            h1: ({ children }) => (
              <h2 className="text-2xl font-bold text-studywise-gray-900 mt-8 mb-3 leading-tight">{children}</h2>
            ),
            h2: ({ children }) => (
              <h3 className="text-xl font-semibold text-studywise-gray-900 mt-7 mb-3 leading-snug">{children}</h3>
            ),
            h3: ({ children }) => (
              <h4 className="text-lg font-semibold text-studywise-gray-800 mt-6 mb-2">{children}</h4>
            ),
            h4: ({ children }) => (
              <h5 className="text-base font-semibold text-studywise-gray-800 mt-5 mb-2">{children}</h5>
            ),
            p: ({ children }) => (
              <p className="text-studywise-gray-700 leading-relaxed mb-4">{children}</p>
            ),
            ul: ({ children }) => (
              <ul className="list-disc list-outside ml-5 mb-4 space-y-1.5 text-studywise-gray-700">{children}</ul>
            ),
            ol: ({ children }) => (
              <ol className="list-decimal list-outside ml-5 mb-4 space-y-1.5 text-studywise-gray-700">{children}</ol>
            ),
            li: ({ children }) => (
              <li className="leading-relaxed [&>p]:mb-1">{children}</li>
            ),
            strong: ({ children }) => (
              <strong className="font-semibold text-studywise-gray-900">{children}</strong>
            ),
            em: ({ children }) => (
              <em className="italic text-studywise-gray-700">{children}</em>
            ),
            blockquote: ({ children }) => (
              <blockquote className="border-l-4 border-primary/40 pl-4 py-1 my-4 bg-primary/5 rounded-r-md text-studywise-gray-700 italic">
                {children}
              </blockquote>
            ),
            code: ({ inline, children }: any) =>
              inline ? (
                <code className="bg-studywise-gray-100 text-studywise-gray-800 px-1.5 py-0.5 rounded text-sm font-mono">
                  {children}
                </code>
              ) : (
                <pre className="bg-studywise-gray-900 text-studywise-gray-100 rounded-lg p-4 overflow-x-auto my-4 text-sm font-mono leading-relaxed">
                  <code>{children}</code>
                </pre>
              ),
            hr: () => (
              <hr className="my-6 border-studywise-gray-200" />
            ),
            a: ({ href, children }) => (
              <a
                href={href}
                target="_blank"
                rel="noopener noreferrer"
                className="text-primary underline underline-offset-2 hover:text-primary/80 transition-colors"
              >
                {children}
              </a>
            ),
            table: ({ children }) => (
              <div className="overflow-x-auto my-4">
                <table className="min-w-full divide-y divide-studywise-gray-200 text-sm">{children}</table>
              </div>
            ),
            thead: ({ children }) => (
              <thead className="bg-studywise-gray-50">{children}</thead>
            ),
            th: ({ children }) => (
              <th className="px-4 py-2 text-left font-semibold text-studywise-gray-900">{children}</th>
            ),
            td: ({ children }) => (
              <td className="px-4 py-2 text-studywise-gray-700 border-t border-studywise-gray-100">{children}</td>
            ),
          }}
        >
          {text}
        </ReactMarkdown>
      </div>

      <ComplexStructures key={module.id} text={original} />

      {/* Test this module */}
      <section className="rounded-xl border border-studywise-gray-200 bg-white p-6 sm:flex sm:items-center sm:justify-between sm:gap-6">
        <div>
          <h2 className="font-semibold text-studywise-gray-900">
            {tested ? 'Test yourself again' : 'Test yourself on this module'}
          </h2>
          <p className="mt-1 text-sm text-studywise-gray-600">
            {tested ? (
              <>
                Your average so far:{' '}
                <span className={`font-medium ${scoreTone(score!.average)}`}>{Math.round(score!.average)}%</span>
                {' '}over {score!.attempts} {score!.attempts === 1 ? 'attempt' : 'attempts'}.
              </>
            ) : (
              'A short quiz on what you just read.'
            )}
          </p>
        </div>
        <Button onClick={onTakeTest} className="mt-4 w-full gap-2 sm:mt-0 sm:w-auto">
          <PlayCircle className="h-4 w-4" aria-hidden="true" />
          {tested ? 'Retake test' : 'Take test'}
        </Button>
      </section>

      {/* Final exam, offered at the end of the course */}
      {isLast && (
        <section className="mt-4 rounded-xl border border-primary/20 bg-primary/5 p-6 sm:flex sm:items-center sm:justify-between sm:gap-6">
          <div>
            <h2 className="font-semibold text-studywise-gray-900">Final exam</h2>
            <p className="mt-1 text-sm text-studywise-gray-600">
              You've reached the last module. Try an exam with questions from every module.
            </p>
          </div>
          <Button onClick={onTakeExam} variant="outline" className="mt-4 w-full gap-2 bg-white sm:mt-0 sm:w-auto">
            <GraduationCap className="h-4 w-4" aria-hidden="true" />
            Take final exam
          </Button>
        </section>
      )}

      {/* Previous / next */}
      <nav className="mt-8 flex items-center justify-between gap-3 border-t border-studywise-gray-200 pt-6" aria-label="Module navigation">
        <Button variant="ghost" onClick={onPrevious} disabled={isFirst} className="gap-1.5">
          <ChevronLeft className="h-4 w-4" aria-hidden="true" />
          Previous
        </Button>
        <Button variant="ghost" onClick={onNext} disabled={isLast} className="gap-1.5">
          Next
          <ChevronRight className="h-4 w-4" aria-hidden="true" />
        </Button>
      </nav>
    </article>
  );
}
