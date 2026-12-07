-- Rebuilding a course starts it fresh: its test results are deleted.
--
-- 20261209090000 moved each result to the matching new module. That was
-- replaced by a simpler rule the student is warned about before rebuilding:
-- a rebuild deletes the course's tests (module tests and final exams), and
-- with them their results, questions and answers (ON DELETE CASCADE).
-- The AI usage log is not linked to tests and keeps its history.

begin;

drop function if exists public.replace_course_modules(uuid, jsonb, jsonb, text, text);

-- Swap a course's modules and delete its tests, in one transaction
--   p_modules: [{id, title, content, module_order, word_count, estimated_read_time, formatted_content?}]
create or replace function public.replace_course_modules(
  p_course_id     uuid,
  p_modules       jsonb,
  p_module_length text,
  p_built_context text
)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  old_ids uuid[];
  results integer;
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

  -- Older tests may only be linked through their module
  select count(*) into results
  from public.test_results r
  join public.tests t on t.id = r.test_id
  where t.course_id = p_course_id or t.module_id = any(old_ids);

  delete from public.tests where course_id = p_course_id or module_id = any(old_ids);
  delete from public.modules where id = any(old_ids);

  insert into public.modules
    (id, course_id, title, content, module_order, word_count, estimated_read_time, formatted_content)
  select (m->>'id')::uuid, p_course_id, m->>'title', m->>'content',
         (m->>'module_order')::integer, (m->>'word_count')::integer,
         (m->>'estimated_read_time')::integer, m->>'formatted_content'
  from jsonb_array_elements(p_modules) as m;

  update public.courses
     set total_modules  = jsonb_array_length(p_modules),
         used_fallback  = false,
         parsing_status = 'completed',
         parsing_error  = null,
         module_length  = p_module_length,
         built_context  = p_built_context,
         updated_at     = now()
   where id = p_course_id;

  return jsonb_build_object('results_deleted', results);
end;
$$;

revoke all on function public.replace_course_modules(uuid, jsonb, text, text) from public, anon, authenticated;
grant execute on function public.replace_course_modules(uuid, jsonb, text, text) to service_role;

-- Rebuild history: results are deleted now, not moved
alter table public.course_rebuilds
  drop column if exists results_moved,
  drop column if exists results_unlinked,
  add column if not exists results_deleted integer;

commit;
