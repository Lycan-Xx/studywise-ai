-- Live updates: the database tells the app when background work finishes, so
-- the app no longer has to keep asking (polling).
--
-- Messages are tiny ({course_id, module_id, status}) and go to a private
-- Realtime channel per user, "user:<uuid>". The app then fetches only what
-- changed. Sending whole rows (Postgres Changes) would push every module's
-- full text over the connection, which is costly on slow networks.

-- Who may listen: signed-in users, only on their own channel
drop policy if exists "Users receive their own live updates" on realtime.messages;
create policy "Users receive their own live updates"
  on realtime.messages
  for select
  to authenticated
  using (realtime.topic() = 'user:' || (select auth.uid())::text);

-- A module's formatted version is ready (or formatting gave up)
create or replace function public.notify_module_formatted()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  owner uuid;
begin
  if new.format_status is distinct from old.format_status and new.format_status in ('done', 'failed') then
    select c.user_id into owner from public.courses c where c.id = new.course_id;
    if owner is not null then
      begin
        perform realtime.send(
          jsonb_build_object('course_id', new.course_id, 'module_id', new.id, 'status', new.format_status),
          'module_formatted',
          'user:' || owner::text,
          true
        );
      exception when others then
        -- A missed message only delays the update (the app falls back to
        -- checking); it must never fail the save itself
        raise warning 'live update not sent: %', sqlerrm;
      end;
    end if;
  end if;
  return null;
end;
$$;

drop trigger if exists modules_notify_formatted on public.modules;
create trigger modules_notify_formatted
  after update of format_status on public.modules
  for each row execute function public.notify_module_formatted();

-- A test's analysis is ready (or failed)
create or replace function public.notify_analysis_ready()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.insights_status is distinct from old.insights_status and new.insights_status in ('ready', 'failed') then
    begin
      perform realtime.send(
        jsonb_build_object('test_id', new.test_id, 'result_id', new.id, 'status', new.insights_status),
        'analysis_ready',
        'user:' || new.user_id::text,
        true
      );
    exception when others then
      raise warning 'live update not sent: %', sqlerrm;
    end;
  end if;
  return null;
end;
$$;

drop trigger if exists test_results_notify_analysis on public.test_results;
create trigger test_results_notify_analysis
  after update of insights_status on public.test_results
  for each row execute function public.notify_analysis_ready();

-- Trigger functions only; nobody calls them directly
revoke all on function public.notify_module_formatted() from public, anon, authenticated;
revoke all on function public.notify_analysis_ready() from public, anon, authenticated;
