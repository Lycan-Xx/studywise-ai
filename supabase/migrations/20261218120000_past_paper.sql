-- Past question papers (docs/past-paper design).
--
-- An upload can be a past exam paper instead of study notes:
--   * course_sources.kind tells the two apart. A 'past_paper' source is not
--     split into modules by its own text; its topics become AI-written study
--     modules and its structure is saved as the course's exam pattern.
--   * courses.exam_pattern holds that pattern (sections, counts, topics,
--     original question texts to avoid repeating, style notes).

begin;

alter table public.course_sources
  add column if not exists kind text not null default 'notes'
  check (kind in ('notes', 'past_paper'));

alter table public.courses
  add column if not exists exam_pattern jsonb;

-- add_course_source now records the source kind.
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
  source_kind text;
begin
  if jsonb_typeof(p_modules) <> 'array' or jsonb_array_length(p_modules) = 0 then
    raise exception 'add_course_source: no modules given';
  end if;

  source_kind := coalesce(nullif(p_source->>'kind', ''), 'notes');
  if source_kind not in ('notes', 'past_paper') then
    raise exception 'add_course_source: unknown source kind %', source_kind;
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

  insert into public.course_sources
    (course_id, filename, file_type, content, detected_headings, heading_detection_method, kind, position)
  values (p_course_id,
          p_source->>'filename',
          p_source->>'file_type',
          p_source->>'content',
          coalesce(p_source->'detected_headings', '[]'::jsonb),
          coalesce(p_source->>'heading_detection_method', 'none'),
          source_kind,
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

-- course_sources_summary includes each source's kind.
create or replace function public.course_sources_summary(p_course_id uuid)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select coalesce(jsonb_agg(row_to_json(x) order by x.position), '[]'::jsonb)
  from (
    select s.id, s.filename, s.file_type, s.kind, s.position, s.created_at as added_at,
           length(s.content) as characters,
           coalesce(array_length(regexp_split_to_array(btrim(s.content), '\s+'), 1), 0) as words,
           (select count(*) from public.modules m where m.source_id = s.id) as modules,
           (select count(*) from public.test_results r join public.tests t on t.id = r.test_id
             join public.modules m on m.id = t.module_id where m.source_id = s.id) as results
    from public.course_sources s
    where s.course_id = p_course_id
  ) x;
$$;

revoke all on function public.add_course_source(uuid, jsonb, jsonb, integer) from public, anon, authenticated;
revoke all on function public.course_sources_summary(uuid) from public, anon, authenticated;
grant execute on function public.add_course_source(uuid, jsonb, jsonb, integer) to service_role;
grant execute on function public.course_sources_summary(uuid) to service_role;

commit;
