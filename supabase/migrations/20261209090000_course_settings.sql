-- Course settings: edit a course's title and instructions, and rebuild its
-- modules without losing test results.
--
-- 1. Rebuilding replaces a course's modules. Test results used to be deleted
--    along with their module (ON DELETE CASCADE). A rebuild now moves each
--    result to the matching new module (replace_course_modules below); a
--    result with no matching module keeps its course and only loses its
--    module link (ON DELETE SET NULL) instead of being deleted.
-- 2. courses.module_length and courses.built_context record how the current
--    modules were built, so the app can tell when the instructions changed.
-- 3. course_rebuilds: one row per rebuild, for the daily limit and to stop two
--    rebuilds of one course running at once.
-- 4. replace_course_modules(): swaps old modules for new ones in one
--    transaction, so a failed rebuild leaves the course exactly as it was.
-- 5. course_source_size(): how long a course's source text is.

begin;

-- 1. Keep test results when a module is deleted
alter table public.tests
  drop constraint if exists tests_module_id_fkey,
  add constraint tests_module_id_fkey
    foreign key (module_id) references public.modules(id) on delete set null;

alter table public.test_results
  drop constraint if exists test_results_module_id_fkey,
  add constraint test_results_module_id_fkey
    foreign key (module_id) references public.modules(id) on delete set null;

-- 2. How the current modules were built
alter table public.courses
  add column if not exists module_length text not null default 'standard',
  add column if not exists built_context text;

alter table public.courses drop constraint if exists courses_module_length_check;
alter table public.courses
  add constraint courses_module_length_check check (module_length in ('short', 'standard', 'long'));

-- Existing courses were built with the instructions they have now
update public.courses set built_context = user_context
where built_context is null and user_context is not null;

-- 3. Rebuild history
create table if not exists public.course_rebuilds (
  id               uuid primary key default gen_random_uuid(),
  course_id        uuid not null references public.courses(id) on delete cascade,
  user_id          uuid not null references auth.users(id) on delete cascade,
  status           text not null default 'running' check (status in ('running', 'done', 'failed')),
  module_length    text not null check (module_length in ('short', 'standard', 'long')),
  modules_before   integer,
  modules_after    integer,
  results_moved    integer,
  results_unlinked integer,
  error            text,
  started_at       timestamptz not null default now(),
  finished_at      timestamptz
);

create index if not exists idx_course_rebuilds_course on public.course_rebuilds (course_id, started_at desc);
create index if not exists idx_course_rebuilds_user on public.course_rebuilds (user_id, started_at desc);
-- One rebuild of a course at a time
create unique index if not exists idx_course_rebuilds_one_running
  on public.course_rebuilds (course_id) where status = 'running';

-- Server only (the app goes through the API)
alter table public.course_rebuilds enable row level security;
revoke all on public.course_rebuilds from public, anon, authenticated;

-- 4. Swap a course's modules in one transaction
--   p_modules: [{id, title, content, module_order, word_count, estimated_read_time, formatted_content?}]
--   p_moves:   {"<old module id>": "<new module id>"} for results to carry over
create or replace function public.replace_course_modules(
  p_course_id     uuid,
  p_modules       jsonb,
  p_moves         jsonb,
  p_module_length text,
  p_built_context text
)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  old_ids  uuid[];
  moved    integer;
  unlinked integer;
begin
  if jsonb_typeof(p_modules) <> 'array' or jsonb_array_length(p_modules) = 0 then
    raise exception 'replace_course_modules: no modules given';
  end if;

  -- Serialises rebuilds of the same course
  perform 1 from public.courses where id = p_course_id for update;
  if not found then
    raise exception 'replace_course_modules: course % not found', p_course_id;
  end if;

  select coalesce(array_agg(id), '{}') into old_ids from public.modules where course_id = p_course_id;

  insert into public.modules
    (id, course_id, title, content, module_order, word_count, estimated_read_time, formatted_content)
  select (m->>'id')::uuid, p_course_id, m->>'title', m->>'content',
         (m->>'module_order')::integer, (m->>'word_count')::integer,
         (m->>'estimated_read_time')::integer, m->>'formatted_content'
  from jsonb_array_elements(p_modules) as m;

  -- Results follow their module to its new version
  update public.tests t
     set module_id = (p_moves->>(t.module_id::text))::uuid
   where t.module_id = any(old_ids) and p_moves ? (t.module_id::text);

  update public.test_results r
     set module_id = (p_moves->>(r.module_id::text))::uuid
   where r.module_id = any(old_ids) and p_moves ? (r.module_id::text);
  get diagnostics moved = row_count;

  -- The rest keep their course but lose the module link (ON DELETE SET NULL)
  select count(*) into unlinked from public.test_results where module_id = any(old_ids);

  delete from public.modules where id = any(old_ids);

  update public.courses
     set total_modules   = jsonb_array_length(p_modules),
         used_fallback   = false,
         parsing_status  = 'completed',
         parsing_error   = null,
         module_length   = p_module_length,
         built_context   = p_built_context,
         updated_at      = now()
   where id = p_course_id;

  return jsonb_build_object('results_moved', moved, 'results_unlinked', unlinked);
end;
$$;

revoke all on function public.replace_course_modules(uuid, jsonb, jsonb, text, text) from public, anon, authenticated;
grant execute on function public.replace_course_modules(uuid, jsonb, jsonb, text, text) to service_role;

-- 5. Size of a course's source text, for the settings panel (the text itself
--    can be hundreds of KB and isn't sent to the app)
create or replace function public.course_source_size(p_course_id uuid)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object(
    'characters', coalesce(length(source_content), 0),
    'words', coalesce(array_length(regexp_split_to_array(btrim(source_content), '\s+'), 1), 0)
  )
  from public.courses
  where id = p_course_id;
$$;

revoke all on function public.course_source_size(uuid) from public, anon, authenticated;
grant execute on function public.course_source_size(uuid) to service_role;

commit;
