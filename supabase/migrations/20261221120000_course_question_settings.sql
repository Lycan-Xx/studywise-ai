-- Per-course question settings. NULL means "use the student's profile default".
alter table public.courses
  add column if not exists question_type text check (question_type in ('mcq', 'true_false', 'mixed')),
  add column if not exists difficulty text check (difficulty in ('easy', 'medium', 'hard')),
  add column if not exists questions_per_module integer check (questions_per_module between 1 and 30),
  add column if not exists exam_question_count integer check (exam_question_count between 1 and 100);
