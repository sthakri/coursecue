-- ============================================================
-- CourseCue schema snapshot only. Do not edit by hand.
-- supabase/migrations/ is the source of truth for schema changes.
-- ============================================================
--
-- Migration: Add notification preferences (Session 16)
-- Run in Supabase SQL Editor:
--   ALTER TABLE public.profiles
--     ADD COLUMN quiet_hours_start smallint check (quiet_hours_start between 0 and 23),
--     ADD COLUMN quiet_hours_end smallint check (quiet_hours_end between 0 and 23),
--     ADD COLUMN nudge_frequency text not null default 'normal' check (nudge_frequency in ('aggressive','normal','minimal')),
--     ADD COLUMN stress_threshold smallint not null default 5 check (stress_threshold between 1 and 20),
--     ADD COLUMN nudge_paused_until timestamptz;

-- Enable pgcrypto for gen_random_uuid()
create extension if not exists "pgcrypto";

-- ============================================================
-- TABLE: profiles
-- ============================================================
create table if not exists public.profiles (
  id            uuid primary key references auth.users(id) on delete cascade,
  canvas_domain text,
  canvas_connection_version uuid not null default gen_random_uuid(),
  canvas_reconnect_required boolean not null default false,
  timezone      text default 'America/Chicago'
    constraint profiles_timezone_shape
    check (timezone is null or timezone ~ '^[A-Za-z][A-Za-z0-9_+\-/]{1,63}$'),
  onboarding_complete boolean not null default false,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  quiet_hours_start   smallint check (quiet_hours_start between 0 and 23),
  quiet_hours_end     smallint check (quiet_hours_end between 0 and 23),
  nudge_frequency     text not null default 'normal' check (nudge_frequency in ('aggressive','normal','minimal')),
  stress_threshold    smallint not null default 5 check (stress_threshold between 1 and 20),
  nudge_paused_until  timestamptz,
  -- Last successful Canvas sync (manual, auto, or scheduled). Set by
  -- syncUserCanvas; shown in the UI as "Last sync". updated_at is NOT this —
  -- it tracks settings edits.
  last_synced_at      timestamptz
);

alter table public.profiles enable row level security;

create policy "profiles: owner select"
  on public.profiles for select
  using (auth.uid() = id);

create policy "profiles: owner insert"
  on public.profiles for insert
  with check (auth.uid() = id);

create policy "profiles: owner update"
  on public.profiles for update
  using (auth.uid() = id)
  with check (auth.uid() = id);

create policy "profiles: owner delete"
  on public.profiles for delete
  using (auth.uid() = id);

create table public.canvas_connections (
  user_id uuid primary key references auth.users(id) on delete cascade,
  canvas_host text not null,
  canvas_user_id bigint check (canvas_user_id > 0),
  encrypted_token text not null,
  connection_version uuid not null default gen_random_uuid(),
  reconnect_required boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  last_synced_at timestamptz
);

-- Protect concurrent first connects and legacy bindings that both read an unbound row.
create function public.guard_canvas_account() returns trigger language plpgsql set search_path = '' as $$
begin
  if old.canvas_host = new.canvas_host and old.canvas_user_id is not null
      and old.canvas_user_id is distinct from new.canvas_user_id then
    raise sqlstate 'PT409' using message = 'Disconnect Canvas first to switch accounts.';
  end if;
  return new;
end;
$$;
create trigger guard_canvas_account before update of canvas_user_id, canvas_host on public.canvas_connections
  for each row execute function public.guard_canvas_account();

alter table public.canvas_connections enable row level security;
revoke all on public.canvas_connections from public, anon, authenticated;
grant select, insert, update, delete on public.canvas_connections to service_role;

-- Table grants override column restrictions. Expose only safe status and preferences.
revoke select, insert, update on public.profiles from public, anon, authenticated;
grant select (id, canvas_domain, canvas_reconnect_required, last_synced_at, timezone,
  onboarding_complete, created_at, updated_at, quiet_hours_start, quiet_hours_end,
  nudge_frequency, stress_threshold, nudge_paused_until) on public.profiles to authenticated;
grant update (timezone, onboarding_complete, updated_at, quiet_hours_start, quiet_hours_end,
  nudge_frequency, stress_threshold, nudge_paused_until) on public.profiles to authenticated;

-- Publish status in the same transaction. Clear status on disconnect.
create function public.publish_canvas_status() returns trigger language plpgsql as $$
begin
  update public.profiles set
    canvas_domain = new.canvas_host,
    canvas_connection_version = coalesce(new.connection_version, gen_random_uuid()),
    canvas_reconnect_required = coalesce(new.reconnect_required, false),
    last_synced_at = new.last_synced_at
  where id = coalesce(new.user_id, old.user_id);
  return null;
end;
$$;
create trigger canvas_status after insert or update or delete on public.canvas_connections
  for each row execute function public.publish_canvas_status();

create sequence public.canvas_sync_run_seq as bigint no cycle;
create table public.canvas_sync_state (
  user_id uuid primary key references public.canvas_connections(user_id) on delete cascade,
  connection_version uuid not null,
  issued_run bigint not null default 0,
  published_run bigint not null default 0 check (published_run between 0 and issued_run),
  published_count integer not null default 0 check (published_count >= 0),
  lease_id uuid,
  lease_expires_at timestamptz,
  check ((lease_id is null) = (lease_expires_at is null))
);
alter table public.canvas_sync_state enable row level security;
revoke all on public.canvas_sync_state, public.canvas_sync_run_seq from public, anon, authenticated;
grant select, insert, update, delete on public.canvas_sync_state to service_role;
grant usage on sequence public.canvas_sync_run_seq to service_role;

-- State is recreated lazily. The sequence survives rotation and disconnect.
create function public.reset_canvas_sync() returns trigger language plpgsql set search_path = '' as $$
begin
  delete from public.canvas_sync_state where user_id = new.user_id;
  return null;
end;
$$;
create trigger canvas_sync_rotation after update of connection_version on public.canvas_connections
  for each row when (old.connection_version is distinct from new.connection_version)
  execute function public.reset_canvas_sync();

create function public.claim_canvas_sync(p_user_id uuid, p_version uuid, p_source text)
returns jsonb language plpgsql set search_path = '' as $$
declare
  conn public.canvas_connections;
  state public.canvas_sync_state;
begin
  if p_source is null or p_source not in ('manual','auto','scheduled') then
    raise exception 'Invalid sync source';
  end if;
  select * into conn from public.canvas_connections
    where user_id = p_user_id and connection_version = p_version for update;
  if not found or (p_source = 'scheduled' and conn.reconnect_required) then
    return jsonb_build_object('status', 'ineligible');
  end if;
  insert into public.canvas_sync_state (user_id, connection_version)
    values (p_user_id, p_version) on conflict (user_id) do nothing;
  select * into strict state from public.canvas_sync_state
    where user_id = p_user_id and connection_version = p_version for update;
  if state.lease_expires_at > clock_timestamp() then
    return jsonb_build_object('status', 'coalesced', 'run', state.issued_run::text);
  end if;
  update public.canvas_sync_state set issued_run = nextval('public.canvas_sync_run_seq'),
    lease_id = gen_random_uuid(), lease_expires_at = clock_timestamp() + interval '120 seconds'
    where user_id = p_user_id returning * into state;
  return jsonb_build_object('status', 'claimed', 'run', state.issued_run::text,
    'lease_id', state.lease_id, 'canvas_host', conn.canvas_host,
    'connection_version', p_version, 'encrypted_token', conn.encrypted_token);
end;
$$;

create function public.renew_canvas_sync(p_user_id uuid, p_version uuid, p_run text, p_lease uuid)
returns boolean language plpgsql set search_path = '' as $$
begin
  perform from public.canvas_connections where user_id = p_user_id and connection_version = p_version for update;
  if not found then return false; end if;
  perform from public.canvas_sync_state where user_id = p_user_id for update;
  update public.canvas_sync_state set lease_expires_at = clock_timestamp() + interval '120 seconds'
    where user_id = p_user_id and connection_version = p_version and issued_run = p_run::bigint
      and lease_id = p_lease and lease_expires_at > clock_timestamp();
  return found;
end;
$$;

create function public.finish_canvas_sync_failure(p_user_id uuid, p_version uuid, p_run text, p_lease uuid, p_reason text)
returns boolean language plpgsql set search_path = '' as $$
begin
  perform from public.canvas_connections where user_id = p_user_id and connection_version = p_version for update;
  if not found then return false; end if;
  perform from public.canvas_sync_state where user_id = p_user_id for update;
  update public.canvas_sync_state set lease_id = null, lease_expires_at = null
    where user_id = p_user_id and connection_version = p_version and issued_run = p_run::bigint
      and lease_id = p_lease and lease_expires_at > clock_timestamp();
  if not found then return false; end if;
  if p_reason in ('token_expired','decrypt_failed') then
    update public.canvas_connections set reconnect_required = true, updated_at = clock_timestamp()
      where user_id = p_user_id;
  end if;
  return true;
end;
$$;

revoke execute on function public.reset_canvas_sync, public.claim_canvas_sync, public.renew_canvas_sync,
  public.finish_canvas_sync_failure from public, anon, authenticated;
grant execute on function public.claim_canvas_sync, public.renew_canvas_sync,
  public.finish_canvas_sync_failure to service_role;

-- ============================================================
-- TABLE: courses
-- ============================================================
create table if not exists public.courses (
  id               uuid primary key default gen_random_uuid(),
  user_id          uuid not null references auth.users(id) on delete cascade,
  canvas_course_id bigint not null,
  canvas_host      text not null,
  term_id          bigint,
  term_name        text,
  term_start_at    timestamptz,
  term_end_at      timestamptz,
  course_start_at  timestamptz,
  course_end_at    timestamptz,
  workflow_state   text,
  enrollments      jsonb,
  last_seen_at     timestamptz,
  archived_at      timestamptz,
  would_archive    boolean,
  archive_reason   text,
  name             text not null,
  color            text not null default '#6366f1',
  is_active        boolean not null default true,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  constraint courses_canvas_identity_key unique (user_id, canvas_host, canvas_course_id),
  unique (user_id, canvas_host, id)
);

alter table public.courses enable row level security;

create policy "courses: owner select"
  on public.courses for select
  using (auth.uid() = user_id);

create policy "courses: owner insert"
  on public.courses for insert
  with check (auth.uid() = user_id);

create policy "courses: owner update"
  on public.courses for update
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

create policy "courses: owner delete"
  on public.courses for delete
  using (auth.uid() = user_id);

-- ============================================================
-- TABLE: assignments
-- ============================================================
create table if not exists public.assignments (
  id                   uuid primary key default gen_random_uuid(),
  user_id              uuid not null references auth.users(id) on delete cascade,
  course_id            uuid not null,
  canvas_host          text not null,
  canvas_course_id     bigint not null,
  canvas_assignment_id bigint not null,
  title                text not null,
  due_at               timestamptz,
  reminder_revision    integer not null default 0,
  points_possible      numeric,
  submission_types     text[] not null default '{}',
  html_url             text,
  estimated_minutes    int,
  priority             smallint not null default 2 check (priority between 1 and 3),
  is_completed         boolean not null default false,
  dismissed_at         timestamptz,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now(),
  constraint assignments_canvas_identity_key unique (user_id, canvas_host, canvas_course_id, canvas_assignment_id),
  unique (user_id, id),
  constraint assignments_course_id_fkey foreign key (user_id, canvas_host, course_id)
    references public.courses(user_id, canvas_host, id) on delete cascade
);

create index if not exists assignments_user_active_due
  on public.assignments (user_id, is_completed, due_at)
  where due_at is not null and dismissed_at is null;

-- Match the active course join even when a dashboard row has no deadline.
create index assignments_visible_course_workload
  on public.assignments (user_id, course_id, is_completed, due_at)
  where dismissed_at is null;

alter table public.assignments enable row level security;

alter table public.canvas_sync_state add column run_started_at timestamptz;

-- Renewals extend expiry but must never move the student edit cutoff.
create function public.stamp_canvas_run() returns trigger language plpgsql set search_path = '' as $$
begin
  new.run_started_at := clock_timestamp();
  return new;
end;
$$;
create trigger stamp_canvas_run before update of issued_run on public.canvas_sync_state
  for each row execute function public.stamp_canvas_run();

-- Filter before pagination and limits, using the caller's assignment and course policies.
create view public.active_assignments with (security_invoker = true) as
  select a.*, c.name as course_name, c.color as course_color from public.assignments a
  join public.courses c on c.id = a.course_id and c.user_id = a.user_id and c.canvas_host = a.canvas_host
  where c.archived_at is null;
revoke all on public.active_assignments from public, anon, authenticated, service_role;
grant select on public.active_assignments to authenticated, service_role;

create function public.course_archive_reason(
  evaluated_at timestamptz, in_roster boolean, end_at timestamptz, seen_at timestamptz, latest_due timestamptz,
  has_assignments boolean default false, has_undated boolean default false
) returns text language sql stable set search_path = '' as $$
  select case
    when in_roster then 'in_roster'
    when seen_at is null then case
      when latest_due > evaluated_at then 'future_due'
      when not has_undated and latest_due < evaluated_at - interval '45 days' then 'inactive'
      when not has_assignments and end_at < evaluated_at - interval '14 days' then 'ended'
      else 'never_seen'
    end
    when end_at is not null then
      case when end_at <= evaluated_at - interval '14 days' then 'ended' else 'within_grace' end
    when seen_at > evaluated_at - interval '45 days' then 'recent_sighting'
    when latest_due > evaluated_at then 'future_due'
    when latest_due >= evaluated_at - interval '30 days' then 'recent_deadline'
    else 'inactive'
  end;
$$;
revoke execute on function public.course_archive_reason from public, anon, authenticated;
grant execute on function public.course_archive_reason to service_role;

create function public.publish_canvas_sync(
  p_user_id uuid, p_version uuid, p_run text, p_lease uuid,
  p_courses jsonb, p_assignments jsonb, p_partial boolean, p_ciphertext text default null
) returns integer language plpgsql security invoker set search_path = '' as $$
declare
  host text;
  state public.canvas_sync_state;
  run_id bigint := p_run::bigint;
  written integer;
begin
  select canvas_host into host from public.canvas_connections
    where user_id = p_user_id and connection_version = p_version for update;
  if not found then raise exception 'Canvas connection changed'; end if;
  select * into state from public.canvas_sync_state
    where user_id = p_user_id and connection_version = p_version for update;
  if not found then raise exception 'Missing Canvas sync state'; end if;
  -- A lost acknowledgement may arrive after another worker has claimed the next run.
  if run_id = state.published_run and run_id > 0 then return state.published_count; end if;
  if run_id is distinct from state.issued_run or run_id <= state.published_run
    or p_lease is null or p_lease is distinct from state.lease_id
    or state.lease_expires_at <= clock_timestamp() then
    raise exception 'Stale Canvas sync';
  end if;
  if p_partial is null or p_courses is null or p_assignments is null then
    raise exception 'Missing Canvas snapshot';
  end if;

  -- Planner-only references can supply a missing parent, never a roster sighting.
  merge into public.courses as prior using jsonb_to_recordset(p_courses) as c(
    canvas_course_id bigint, name text, in_roster boolean, term_id bigint, term_name text,
    term_start_at timestamptz, term_end_at timestamptz, course_start_at timestamptz,
    course_end_at timestamptz, workflow_state text, enrollments jsonb)
  on prior.user_id = p_user_id and prior.canvas_host = host and prior.canvas_course_id = c.canvas_course_id
  when matched and c.in_roster then update set
    name = coalesce(nullif(btrim(c.name), ''), prior.name),
    term_id = c.term_id, term_name = c.term_name, term_start_at = c.term_start_at, term_end_at = c.term_end_at,
    course_start_at = c.course_start_at, course_end_at = c.course_end_at,
    workflow_state = c.workflow_state, enrollments = c.enrollments,
    archived_at = null, would_archive = false, archive_reason = 'in_roster',
    last_seen_at = case when p_partial then prior.last_seen_at else state.run_started_at end
  when not matched then insert (user_id, canvas_host, canvas_course_id, name, term_id, term_name,
    term_start_at, term_end_at, course_start_at, course_end_at, workflow_state, enrollments, last_seen_at)
  values (p_user_id, host, c.canvas_course_id, coalesce(nullif(btrim(c.name), ''), 'Course ' || c.canvas_course_id),
    c.term_id, c.term_name, c.term_start_at, c.term_end_at, c.course_start_at, c.course_end_at,
    c.workflow_state, c.enrollments, case when c.in_roster and not p_partial then state.run_started_at end);

  -- Preserve legacy quiz/discussion UUIDs when the same course and URL identify the item.
  update public.assignments a set canvas_assignment_id = item.canvas_assignment_id
    from jsonb_to_recordset(p_assignments) as item(canvas_course_id bigint, canvas_assignment_id bigint, html_url text)
    where a.user_id = p_user_id and a.canvas_host = host and a.canvas_course_id = item.canvas_course_id
      and a.canvas_assignment_id > 0 and item.canvas_assignment_id < 0 and a.html_url = item.html_url and item.html_url <> ''
      and not exists (select from public.assignments other where other.user_id = p_user_id and other.canvas_host = host
        and other.canvas_course_id = a.canvas_course_id and other.html_url = a.html_url and other.id <> a.id)
      and not exists (select from public.assignments dest where dest.user_id = p_user_id and dest.canvas_host = host
        and dest.canvas_course_id = item.canvas_course_id and dest.canvas_assignment_id = item.canvas_assignment_id);

  insert into public.assignments as current_row (user_id, canvas_host, course_id, canvas_course_id,
    canvas_assignment_id, title, due_at, points_possible, submission_types, html_url, is_completed, priority)
    select p_user_id, host, c.id, item.canvas_course_id, item.canvas_assignment_id, item.title,
      item.due_at, item.points_possible, coalesce(item.submission_types, '{}'), item.html_url,
      coalesce(item.is_completed, false), 3
    from jsonb_to_recordset(p_assignments) as item(canvas_course_id bigint, canvas_assignment_id bigint,
      title text, due_at timestamptz, points_possible numeric, submission_types text[], html_url text, is_completed boolean)
    -- An unmapped course must violate course_id NOT NULL and abort the entire snapshot.
    left join public.courses c on c.user_id = p_user_id and c.canvas_host = host and c.canvas_course_id = item.canvas_course_id
    on conflict on constraint assignments_canvas_identity_key do update set
      course_id = excluded.course_id, title = excluded.title, due_at = excluded.due_at,
      points_possible = excluded.points_possible, submission_types = excluded.submission_types,
      html_url = excluded.html_url,
      is_completed = current_row.is_completed or
        (excluded.is_completed and current_row.updated_at < state.run_started_at),
      updated_at = case when excluded.is_completed and not current_row.is_completed
        and current_row.updated_at < state.run_started_at then clock_timestamp() else current_row.updated_at end
    where current_row.dismissed_at is null;
  get diagnostics written = row_count;

  -- Accessible partial work is replayable, but only a complete fetch certifies freshness.
  if not p_partial then
    with decisions as (
      select c.id, public.course_archive_reason(state.run_started_at, roster.in_roster,
        case when c.last_seen_at is null then coalesce(c.course_end_at, c.term_end_at)
          else coalesce((select max(e.end_at) from jsonb_to_recordset(nullif(c.enrollments, 'null'))
          as e(end_at timestamptz)), c.course_end_at, c.term_end_at) end,
        c.last_seen_at, work.latest_due, work.has_assignments, work.has_undated) as reason
      from public.courses c
      cross join lateral (
        select max(a.due_at) as latest_due, count(*) > 0 as has_assignments,
          count(a.due_at) < count(*) as has_undated
        from public.assignments a where a.user_id = p_user_id and a.canvas_host = host and a.course_id = c.id
      ) work
      left join jsonb_to_recordset(p_courses) as roster(canvas_course_id bigint, in_roster boolean)
        on roster.canvas_course_id = c.canvas_course_id
      where c.user_id = p_user_id and c.canvas_host = host
    ), evaluated as (
      select id, reason, reason in ('ended', 'inactive') as eligible from decisions
    )
    update public.courses c set would_archive = d.eligible, archive_reason = d.reason,
      archived_at = case when d.eligible then coalesce(c.archived_at, state.run_started_at) else c.archived_at end
      from evaluated d where c.id = d.id and c.user_id = p_user_id and c.canvas_host = host;

    if p_ciphertext is not null and p_ciphertext not like 'v2:_%' then
      raise exception 'Invalid Canvas ciphertext upgrade';
    end if;
    update public.canvas_connections set last_synced_at = clock_timestamp(), reconnect_required = false,
      updated_at = clock_timestamp(), encrypted_token = case
        when encrypted_token like 'v2:%' then encrypted_token else coalesce(p_ciphertext, encrypted_token) end
      where user_id = p_user_id and connection_version = p_version;
    if not found then raise exception 'Canvas connection changed'; end if;
  end if;
  update public.canvas_sync_state set published_run = run_id, published_count = written,
    lease_id = null, lease_expires_at = null
    where user_id = p_user_id and connection_version = p_version and issued_run = run_id
      and lease_id = p_lease and lease_expires_at > clock_timestamp();
  if not found then raise exception 'Lost Canvas lease during publish'; end if;
  return written;
end;
$$;

revoke execute on function public.publish_canvas_sync from public, anon, authenticated;
grant execute on function public.publish_canvas_sync to service_role;

create policy "assignments: owner select"
  on public.assignments for select
  using (auth.uid() = user_id);

create policy "assignments: owner insert"
  on public.assignments for insert
  with check (auth.uid() = user_id);

create policy "assignments: owner update"
  on public.assignments for update
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

create policy "assignments: owner delete"
  on public.assignments for delete
  using (auth.uid() = user_id);

-- ============================================================
-- TABLE: push_subscriptions
-- ============================================================
create table if not exists public.push_subscriptions (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null references auth.users(id) on delete cascade,
  endpoint   text not null unique,
  p256dh     text not null,
  auth       text not null,
  created_at timestamptz not null default now()
);

create index if not exists push_subscriptions_user_id
  on public.push_subscriptions (user_id);

alter table public.push_subscriptions enable row level security;

create policy "push_subscriptions: owner select"
  on public.push_subscriptions for select
  using (auth.uid() = user_id);

create policy "push_subscriptions: owner insert"
  on public.push_subscriptions for insert
  with check (auth.uid() = user_id);

create policy "push_subscriptions: owner update"
  on public.push_subscriptions for update
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

create policy "push_subscriptions: owner delete"
  on public.push_subscriptions for delete
  using (auth.uid() = user_id);

-- ============================================================
-- TABLE: productive_windows
-- ============================================================
create table if not exists public.productive_windows (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null references auth.users(id) on delete cascade,
  day_of_week  smallint not null check (day_of_week between 0 and 6), -- 0=Sun, 6=Sat
  hour_of_day  smallint not null check (hour_of_day between 0 and 23),
  score        numeric(4,3) not null default 0 check (score between 0 and 1), -- max 1.000, 3 decimal places — safe at current threshold range (0.02–0.07)
  updated_at   timestamptz not null default now(),
  unique (user_id, day_of_week, hour_of_day)
);

alter table public.productive_windows enable row level security;

create policy "productive_windows: owner select"
  on public.productive_windows for select
  using (auth.uid() = user_id);

create policy "productive_windows: owner insert"
  on public.productive_windows for insert
  with check (auth.uid() = user_id);

create policy "productive_windows: owner update"
  on public.productive_windows for update
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

create policy "productive_windows: owner delete"
  on public.productive_windows for delete
  using (auth.uid() = user_id);

-- ============================================================
-- TABLE: nudge_logs
-- Deduplication log for sent push notifications
-- ============================================================
create table if not exists public.nudge_logs (
  reminder_revision integer not null default 0,
  id             uuid primary key default gen_random_uuid(),
  user_id        uuid not null references public.profiles(id) on delete cascade,
  assignment_id  uuid,
  nudge_type     text not null check (nudge_type in ('productive_window', '12h', '6h', '1h', 'overdue', 'token_expired')),
  sent_at        timestamptz not null default now(),
  constraint nudge_logs_assignment_id_fkey foreign key (user_id, assignment_id)
    references public.assignments(user_id, id) on delete cascade
);

-- One claim slot per assignment and type. A new deadline can replace a stale slot.
-- Non-partial (unlike a `where assignment_id is not null` variant): partial
-- unique indexes cannot be inferred by PostgREST upsert ON CONFLICT targets
-- (error 42P10). NULL assignment_id rows (productive_window) stay unrestricted
-- since Postgres treats NULLs as distinct. Applied to prod 2026-08-23.
create unique index if not exists nudge_logs_dedup
  on public.nudge_logs (user_id, assignment_id, nudge_type);

create index if not exists nudge_logs_user_type_time
  on public.nudge_logs (user_id, nudge_type, sent_at desc);

alter table public.nudge_logs enable row level security;

create policy "nudge_logs: owner select"
  on public.nudge_logs for select
  using (auth.uid() = user_id);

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

-- Both deadline upserts and claim_nudge inserts can race a sync after candidate selection.
create function public.skip_archived_nudge() returns trigger language plpgsql set search_path = '' as $$
begin
  if new.assignment_id is not null and exists (
    select from public.assignments a join public.courses c on c.id = a.course_id and c.user_id = a.user_id
    where a.user_id = new.user_id and a.id = new.assignment_id and c.archived_at is not null
  ) then return null; end if;
  return new;
end;
$$;
create trigger skip_archived_nudge before insert on public.nudge_logs
  for each row execute function public.skip_archived_nudge();

-- The productive cooldown spans assignments. Serialize on the owner before
-- reading history so workers choosing different nearest assignments also compete.
create function public.claim_nudge(p_user_id uuid, p_assignment_id uuid, p_type text)
returns uuid language plpgsql security invoker set search_path = '' as $$
declare
  cooldown interval := interval '24 hours';
  claimed uuid;
begin
  if p_assignment_id is null or p_type is null or p_type not in ('productive_window', 'overdue') then
    raise exception 'Invalid nudge claim';
  end if;
  if p_type = 'productive_window' then
    select case when nudge_frequency = 'aggressive' then interval '4 hours' else interval '20 hours' end
      into strict cooldown from public.profiles where id = p_user_id for no key update;
    if exists (select from public.nudge_logs where user_id = p_user_id and nudge_type = p_type
      and sent_at >= clock_timestamp() - cooldown) then return null; end if;
  end if;

  -- A fresh ID fences a late release by the previous winner.
  insert into public.nudge_logs as history (user_id, assignment_id, nudge_type, sent_at)
    values (p_user_id, p_assignment_id, p_type, clock_timestamp())
    on conflict (user_id, assignment_id, nudge_type) do update
      set sent_at = excluded.sent_at, id = excluded.id
      where history.sent_at < excluded.sent_at - cooldown
    returning id into claimed;
  return claimed;
end;
$$;
revoke execute on function public.claim_nudge from public, anon, authenticated;
grant execute on function public.claim_nudge to service_role;

-- Pre-cutover rows cannot prove provider acceptance. Keep them suppressing replays.
alter table public.nudge_logs add column delivery_state text not null default 'uncertain'
  check (delivery_state in ('claimed','delivered','uncertain','rejected'));
alter table public.nudge_logs alter column delivery_state set default 'claimed';
create index nudge_pending_expiry on public.nudge_logs(sent_at) where delivery_state = 'claimed';

-- Each new slot ID starts a five-minute lease on the database clock.
create function public.start_nudge_lease() returns trigger language plpgsql set search_path = '' as $$
begin
  if new.nudge_type = 'token_expired' then
    perform from public.profiles where id = new.user_id for no key update;
    if exists (select from public.nudge_logs where user_id = new.user_id and nudge_type = new.nudge_type
      and sent_at >= clock_timestamp() - interval '72 hours') then return null; end if;
  end if;
  new.delivery_state := 'claimed';
  new.sent_at := clock_timestamp();
  return new;
end;
$$;
create trigger start_nudge_lease before insert or update of id on public.nudge_logs
  for each row execute function public.start_nudge_lease();

-- Expiry transfers only the right to record uncertainty, never the right to send.
create function public.transition_nudges(action text, ids uuid[] default null)
returns integer language plpgsql security invoker set search_path = '' as $$
declare
  affected integer;
begin
  if action = 'expire' then
    update public.nudge_logs set delivery_state = 'uncertain'
      where delivery_state = 'claimed' and sent_at <= clock_timestamp() - interval '5 minutes';
  elsif action = 'release' then
    delete from public.nudge_logs where id = any(ids) and delivery_state = 'claimed'
      and sent_at > clock_timestamp() - interval '5 minutes';
  elsif action in ('check','delivered','uncertain','rejected') then
    update public.nudge_logs set delivery_state = case when action = 'check' then 'claimed' else action end
      where id = any(ids) and delivery_state = 'claimed' and sent_at > clock_timestamp() - interval '5 minutes';
  else
    raise exception 'Invalid nudge transition';
  end if;
  get diagnostics affected = row_count;
  return affected;
end;
$$;
revoke execute on function public.transition_nudges from public, anon, authenticated;
grant execute on function public.transition_nudges to service_role;


-- ============================================================
-- TABLE: nudge_events
-- Append-only per-send history (Insights "Nudge Summary" reads this;
-- nudge_logs above is only a dedup/claim table, NOT a send log)
-- ============================================================
create table if not exists public.nudge_events (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references public.profiles(id) on delete cascade,
  nudge_type  text not null check (nudge_type in ('productive_window', '12h', '6h', '1h', 'overdue', 'token_expired')),
  sent_at     timestamptz not null default now()
);

create index if not exists nudge_events_user_time
  on public.nudge_events (user_id, sent_at desc);

alter table public.nudge_events enable row level security;

-- Owner reads only; writes are service-role (RLS-bypassed).
create policy "nudge_events: owner select"
  on public.nudge_events for select
  using (auth.uid() = user_id);
