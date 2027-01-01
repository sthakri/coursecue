begin;

-- Existing claims belong to the deadline visible at cutover.
alter table public.assignments add column reminder_revision integer not null default 0;
alter table public.nudge_logs add column reminder_revision integer not null default 0;

-- Append after the course fields. Fresh and upgraded databases have different
-- physical column orders and PostgreSQL requires existing view positions to match.
do $$
declare
  columns_sql text;
begin
  select string_agg(format('a.%I', attname), ', ' order by attnum) into columns_sql
    from pg_attribute where attrelid = 'public.active_assignments'::regclass
    and attnum > 0 and not attisdropped and attname not in ('course_name', 'course_color');
  execute format('create or replace view public.active_assignments with (security_invoker = true) as
    select %s, c.name as course_name, c.color as course_color, a.reminder_revision
    from public.assignments a join public.courses c
      on c.id = a.course_id and c.user_id = a.user_id and c.canvas_host = a.canvas_host
    where c.archived_at is null', columns_sql);
end;
$$;

create function public.advance_reminder_revision() returns trigger language plpgsql set search_path = '' as $$
begin
  new.reminder_revision := old.reminder_revision;
  if new.due_at is distinct from old.due_at then
    new.reminder_revision := old.reminder_revision + 1;
  end if;
  return new;
end;
$$;
create trigger advance_reminder_revision before update on public.assignments
  for each row execute function public.advance_reminder_revision();

-- Serialize with sync and competing workers. Keep the existing unique key for
-- cooldown claims and let ON CONFLICT ignore replays of the current bucket.
create function public.check_deadline_revision() returns trigger language plpgsql set search_path = '' as $$
begin
  perform from public.assignments where user_id = new.user_id and id = new.assignment_id
    and reminder_revision = new.reminder_revision for no key update;
  if not found then return null; end if;

  delete from public.nudge_logs where user_id = new.user_id and assignment_id = new.assignment_id
    and nudge_type = new.nudge_type and reminder_revision <> new.reminder_revision;
  return new;
end;
$$;
create trigger check_deadline_revision before insert on public.nudge_logs
  for each row when (new.nudge_type in ('12h','6h','1h'))
  execute function public.check_deadline_revision();

commit;
