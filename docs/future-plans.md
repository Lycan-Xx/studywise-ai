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
