# Future plans

Deferred features and known gaps. Not scheduled yet.

## Essay and "answer any N of M" exams

The app only stores and grades `mcq` and `true_false` questions. A past paper
made of short-answer or essay questions (e.g. CHM415: five numbered questions
with a/b/c parts, "ANSWER ANY THREE (3) ONLY") is therefore coerced into
multiple-choice when its pattern is read, and the choice rule is dropped: the
generated test asks every question.

To support papers like this properly:

- Add short-answer/essay question types, an essay answer box, and grading
  against a model answer or rubric (AI-assisted).
- Extend the exam pattern to keep question sub-parts, uneven marks and the
  "answer N of M" rule instead of flattening the paper into one section.
- Let a test present optional questions and score only the subset the student
  chooses to answer.

## Extended onboarding: preferences that personalize everything

Add an optional extended onboarding flow after sign-up (and reachable later
from Settings) where students mark how they learn best and what they are
preparing for. Store the answers on `user_profiles` so every generation can
use them without re-asking.

What to collect:

- Goal and timeline: exam date, target grade, subject confidence (per course
  or subject), and whether they are learning for school, university or work.
- Learning preferences: analogy-first vs step-by-step vs exam-first, short vs
  detailed notes, worked examples before or after the idea, and reading level.
- Study habits: preferred session length, daily goal, best study time, and
  whether they want reminders.
- Exam preferences: default question level (friendly labels), preferred
  question type mix, and exam board/format if known.
- Accessibility: language, handwriting/OCR needs, large text, audio playback.

How it should be used:

- **Courses:** default module length, section titles, formatting and the tone
  of AI-written notes from past papers; course-level Instructions override
  profile defaults.
- **Study notes and simplified explanations:** reading level, analogy use,
  example-first ordering and amount of detail.
- **Tests and exams:** default friendly difficulty, question style and
  feedback tone; course question settings still win.
- **Analysis:** feedback tone, how much explanation is shown, and next steps
  (for example, more exam drills or more concept revision).
- **Dashboard/reminders:** study plan suggestions based on exam date and
  preferred session length.

Implementation notes:

- Keep every step skippable with safe defaults; show what each answer changes
  so students understand why they are answering.
- Save as structured profile fields (or a versioned JSON column), expose them
  in Settings, and let students edit them anytime.
- Pass only the relevant preferences into each prompt (avoid stuffing every
  answer into every request).
- When preferences change, clear cached per-course outputs that depend on them
  (`modules.study_content`, formatted modules if affected) so the next open
  reflects the new preferences.
