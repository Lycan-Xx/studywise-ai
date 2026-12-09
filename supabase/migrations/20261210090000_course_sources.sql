-- A course can be built from several sources (docs/course-settings-plan.md, step 2).
--
-- Each source keeps the text extracted from one upload (not the file itself).
-- Modules record the source they came from, so a source's modules can be
-- removed with it, and a rebuild splits each source on its own.
--
-- Adding material appends new modules: existing modules and scores are left
-- alone. Removing a source deletes its modules and their module tests (with
-- results); final exams are kept as history. Both run as one transaction.
--
-- courses.source_content stays as it is (the first source), for the course
-- search index and older code.

begin;

create table if not exists public.course_sources (
  id                        uuid primary key default gen_random_uuid(),
  course_id                 uuid not null references public.courses(id) on delete cascade,
  filename                  text not null,
  file_type                 text not null,
  content                   text not null check (length(btrim(content)) > 0),
  detected_headings         jsonb not null default '[]'::jsonb,
  heading_detection_method  text not null default 'none',
  -- Order of the sources in the course (their modules follow this order)
  position                  integer not null,
  created_at                timestamptz not null default now()
);
create index if not exists idx_course_sources_course on public.course_sources (course_id, position);

-- Only the server (service role) reads and writes sources
alter table public.course_sources enable row level security;
revoke all on table public.course_sources from anon, authenticated;

alter table public.modules
  add column if not exists source_id uuid references public.course_sources(id) on delete set null;
create index if not exists idx_modules_source on public.modules (source_id);

-- Every existing course gets its one source, and its modules point to it
insert into public.course_sources (course_id, filename, file_type, content, detected_headings, heading_detection_method, position, created_at)
select c.id,
       coalesce(nullif(btrim(c.source_filename), ''), 'Uploaded text'),
       coalesce(nullif(btrim(c.source_file_type), ''), 'txt'),
       c.source_content,
       coalesce(c.detected_headings, '[]'::jsonb),
       coalesce(c.heading_detection_method, 'none'),
       1,
       coalesce(c.created_at, now())
from public.courses c
where length(btrim(coalesce(c.source_content, ''))) > 0
  and not exists (select 1 from public.course_sources s where s.course_id = c.id);

update public.modules m
   set source_id = s.id
  from public.course_sources s
 where s.course_id = m.course_id
   and s.position = 1
   and m.source_id is null;

-- ─── Add a source and its modules ───────────────────────────────────────────
--   p_source:  {filename, file_type, content, detected_headings, heading_detection_method}
--   p_modules: [{id, title, content, module_order, word_count, estimated_read_time}]
--              module_order counts from 1 within the source; they go after the course's modules
create or replace function public.add_course_source(
  p_course_id   uuid,
  p_source      jsonb,
  p_modules     jsonb,
  p_max_sources integer
)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  new_source uuid;
  next_position integer;
  last_order integer;
  sources integer;
  total integer;
begin
  if jsonb_typeof(p_modules) <> 'array' or jsonb_array_length(p_modules) = 0 then
    raise exception 'add_course_source: no modules given';
  end if;

  -- One change to a course's modules at a time (rebuilds take the same lock)
  perform 1 from public.courses where id = p_course_id for update;
  if not found then
    raise exception 'add_course_source: course % not found', p_course_id;
  end if;

  select count(*), coalesce(max(position), 0) + 1 into sources, next_position
    from public.course_sources where course_id = p_course_id;
  if sources >= p_max_sources then
    raise exception 'add_course_source: course already has % sources', sources using errcode = 'P0002';
  end if;

  insert into public.course_sources (course_id, filename, file_type, content, detected_headings, heading_detection_method, position)
  values (p_course_id,
          p_source->>'filename',
          p_source->>'file_type',
          p_source->>'content',
          coalesce(p_source->'detected_headings', '[]'::jsonb),
          coalesce(p_source->>'heading_detection_method', 'none'),
          next_position)
  returning id into new_source;

  select coalesce(max(module_order), 0) into last_order from public.modules where course_id = p_course_id;

  insert into public.modules
    (id, course_id, source_id, title, content, module_order, word_count, estimated_read_time)
  select (m->>'id')::uuid, p_course_id, new_source, m->>'title', m->>'content',
         last_order + (m->>'module_order')::integer, (m->>'word_count')::integer,
         (m->>'estimated_read_time')::integer
  from jsonb_array_elements(p_modules) as m;

  select count(*) into total from public.modules where course_id = p_course_id;
  update public.courses set total_modules = total, updated_at = now() where id = p_course_id;

  return jsonb_build_object('source_id', new_source, 'modules_added', jsonb_array_length(p_modules), 'total_modules', total);
end;
$$;

-- ─── Remove a source and its modules ────────────────────────────────────────
-- Deletes the source's module tests (results, questions and answers cascade).
-- Final exams are kept. A course keeps at least one source.
create or replace function public.remove_course_source(
  p_course_id uuid,
  p_source_id uuid
)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  ids uuid[];
  results integer;
  total integer;
begin
  perform 1 from public.courses where id = p_course_id for update;
  if not found then
    raise exception 'remove_course_source: course % not found', p_course_id;
  end if;

  perform 1 from public.course_sources where id = p_source_id and course_id = p_course_id;
  if not found then
    raise exception 'remove_course_source: source not in this course' using errcode = 'P0002';
  end if;
  if (select count(*) from public.course_sources where course_id = p_course_id) <= 1 then
    raise exception 'remove_course_source: a course keeps at least one source' using errcode = 'P0003';
  end if;

  select coalesce(array_agg(id), '{}') into ids
    from public.modules where course_id = p_course_id and source_id = p_source_id;

  select count(*) into results
    from public.test_results r join public.tests t on t.id = r.test_id
   where t.module_id = any(ids);

  delete from public.tests where module_id = any(ids);
  delete from public.modules where id = any(ids);
  delete from public.course_sources where id = p_source_id;

  -- Close the gap in the module numbers
  update public.modules m
     set module_order = o.n
    from (select id, row_number() over (order by module_order, created_at) as n
            from public.modules where course_id = p_course_id) o
   where m.id = o.id and m.module_order <> o.n;

  select count(*) into total from public.modules where course_id = p_course_id;
  update public.courses set total_modules = total, updated_at = now() where id = p_course_id;

  return jsonb_build_object('modules_removed', coalesce(array_length(ids, 1), 0), 'results_deleted', results, 'total_modules', total);
end;
$$;

-- ─── The sources of a course, for its settings ──────────────────────────────
create or replace function public.course_sources_summary(p_course_id uuid)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select coalesce(jsonb_agg(row_to_json(x) order by x.position), '[]'::jsonb)
  from (
    select s.id, s.filename, s.file_type, s.position, s.created_at as added_at,
           length(s.content) as characters,
           coalesce(array_length(regexp_split_to_array(btrim(s.content), '\s+'), 1), 0) as words,
           (select count(*) from public.modules m where m.source_id = s.id) as modules,
           (select count(*) from public.test_results r join public.tests t on t.id = r.test_id
             join public.modules m on m.id = t.module_id where m.source_id = s.id) as results
    from public.course_sources s
    where s.course_id = p_course_id
  ) x;
$$;

-- ─── Rebuild: the same swap, with each module's source ──────────────────────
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
    (id, course_id, source_id, title, content, module_order, word_count, estimated_read_time, formatted_content)
  select (m->>'id')::uuid, p_course_id, (m->>'source_id')::uuid, m->>'title', m->>'content',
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

revoke all on function public.add_course_source(uuid, jsonb, jsonb, integer) from public, anon, authenticated;
revoke all on function public.remove_course_source(uuid, uuid) from public, anon, authenticated;
revoke all on function public.course_sources_summary(uuid) from public, anon, authenticated;
revoke all on function public.replace_course_modules(uuid, jsonb, text, text) from public, anon, authenticated;
grant execute on function public.add_course_source(uuid, jsonb, jsonb, integer) to service_role;
grant execute on function public.remove_course_source(uuid, uuid) to service_role;
grant execute on function public.course_sources_summary(uuid) to service_role;
grant execute on function public.replace_course_modules(uuid, jsonb, text, text) to service_role;
grant select, insert, update, delete on table public.course_sources to service_role;

commit;
