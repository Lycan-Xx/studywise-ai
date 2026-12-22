-- A past paper added next to handouts gives no modules: it only sets the exam
-- style and topic weights. add_course_source accepts an empty module list for
-- that kind (and only that kind).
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
  source_kind := coalesce(nullif(p_source->>'kind', ''), 'notes');
  if source_kind not in ('notes', 'past_paper') then
    raise exception 'add_course_source: unknown source kind %', source_kind;
  end if;
  if jsonb_typeof(p_modules) <> 'array' or (jsonb_array_length(p_modules) = 0 and source_kind <> 'past_paper') then
    raise exception 'add_course_source: no modules given';
  end if;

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

revoke all on function public.add_course_source(uuid, jsonb, jsonb, integer) from public, anon, authenticated;
grant execute on function public.add_course_source(uuid, jsonb, jsonb, integer) to service_role;
