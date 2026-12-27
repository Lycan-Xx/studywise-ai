import { useState } from 'react';
import { Loader2 } from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { Label } from '../ui/label';
import { useToast } from '@/hooks/use-toast';
import { queryKeys } from '@/lib/queries';
import type { CourseSettings } from '@/lib/queries';
import { useCourseStore } from '../../stores/useCourseStore';
import { DIFFICULTY_OPTIONS, type QuestionDifficulty } from '@shared/difficulty';

const TYPES = [
  { value: 'mcq', label: 'Multiple choice' },
  { value: 'true_false', label: 'True / false' },
  { value: 'mixed', label: 'Mixed' },
] as const;

/** How this course's tests and exams are generated */
export function QuestionSettingsSection({ courseId, settings }: { courseId: string; settings: CourseSettings }) {
  const { updateCourse } = useCourseStore();
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const saved = settings.questions;
  const defaults = settings.question_defaults;

  const [type, setType] = useState(saved?.question_type ?? defaults.type);
  const [difficulty, setDifficulty] = useState(saved?.difficulty ?? defaults.difficulty);
  const [perModule, setPerModule] = useState(String(saved?.questions_per_module ?? defaults.per_module));
  const [examCount, setExamCount] = useState(String(saved?.exam_question_count ?? ''));
  const [saving, setSaving] = useState(false);

  if (!saved) return <p className="text-xs text-studywise-gray-500">Question settings aren't available yet. Please try again later.</p>;

  const inRange = (v: string, max: number) => /^\d+$/.test(v) && Number(v) >= 1 && Number(v) <= max;
  const valid = inRange(perModule, 30) && (examCount === '' || inRange(examCount, 100));

  const save = async () => {
    setSaving(true);
    try {
      await updateCourse(courseId, {
        question_type: type,
        difficulty,
        questions_per_module: Number(perModule),
        exam_question_count: examCount === '' ? null : Number(examCount),
      });
      await queryClient.invalidateQueries({ queryKey: queryKeys.courseSettings(courseId) });
      toast({ title: 'Question settings saved' });
    } catch (err) {
      toast({ title: 'Could not save', description: err instanceof Error ? err.message : 'Please try again.', variant: 'destructive' });
    } finally {
      setSaving(false);
    }
  };

  const choices = <T extends string>(label: string, options: ReadonlyArray<{ value: T; label: string }>, value: string, pick: (v: T) => void) => (
    <div>
      <p className="mb-1.5 text-xs font-medium text-studywise-gray-700">{label}</p>
      <div className="grid grid-cols-3 gap-2" role="group" aria-label={label}>
        {options.map((o) => (
          <Button key={o.value} type="button" size="sm" variant={value === o.value ? 'default' : 'outline'} aria-pressed={value === o.value} onClick={() => pick(o.value)}>
            {o.label}
          </Button>
        ))}
      </div>
    </div>
  );

  return (
    <div className="space-y-4">
      {choices('Question type', TYPES, type, setType)}
      <div>
        <p className="mb-1.5 text-xs font-medium text-studywise-gray-700">Question level</p>
        <div className="grid gap-2" role="group" aria-label="Question level">
          {DIFFICULTY_OPTIONS.map((o) => {
            const active = difficulty === o.value;
            return (
              <button
                key={o.value}
                type="button"
                aria-pressed={active}
                onClick={() => setDifficulty(o.value as QuestionDifficulty)}
                className={`w-full rounded-lg border px-3 py-2.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                  active
                    ? 'border-primary bg-primary/5 ring-1 ring-primary'
                    : 'border-studywise-gray-200 bg-white hover:border-studywise-gray-300 hover:bg-studywise-gray-50'
                }`}
              >
                <span className="block text-sm font-medium text-studywise-gray-900">{o.label}</span>
                <span className="mt-0.5 block text-xs leading-relaxed text-studywise-gray-500">{o.description}</span>
              </button>
            );
          })}
        </div>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div>
          <Label htmlFor="per-module" className="text-xs">Per module test (1–30)</Label>
          <Input id="per-module" inputMode="numeric" value={perModule} onChange={(e) => setPerModule(e.target.value.trim())} />
        </div>
        <div>
          <Label htmlFor="exam-count" className="text-xs">Final exam (1–100)</Label>
          <Input id="exam-count" inputMode="numeric" value={examCount} placeholder="Auto" onChange={(e) => setExamCount(e.target.value.trim())} />
        </div>
      </div>
      <p className="text-xs text-studywise-gray-500">
        Auto means 20, or the past paper's total. A past paper also sets the question types.
      </p>
      <Button onClick={save} disabled={!valid || saving} size="sm" className="w-full">
        {saving && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
        Save question settings
      </Button>
    </div>
  );
}
