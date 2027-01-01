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
  encrypted_token text not null,
  connection_version uuid not null default gen_random_uuid(),
  reconnect_required boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  last_synced_at timestamptz
);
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
  name             text not null,
  color            text not null default '#6366f1',
  is_active        boolean not null default true,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  unique (user_id, canvas_course_id),
  unique (user_id, id)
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
  constraint assignments_course_id_fkey foreign key (user_id, course_id)
    references public.courses(user_id, id) on delete cascade
);

create index if not exists assignments_user_active_due
  on public.assignments (user_id, is_completed, due_at)
  where due_at is not null and dismissed_at is null;

alter table public.assignments enable row level security;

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
  id             uuid primary key default gen_random_uuid(),
  user_id        uuid not null references public.profiles(id) on delete cascade,
  assignment_id  uuid,
  nudge_type     text not null check (nudge_type in ('productive_window', '12h', '6h', '1h', 'overdue', 'token_expired')),
  sent_at        timestamptz not null default now(),
  constraint nudge_logs_assignment_id_fkey foreign key (user_id, assignment_id)
    references public.assignments(user_id, id) on delete cascade
);

-- Unique index: each assignment can only receive each nudge type once.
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
