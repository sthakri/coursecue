begin;

-- Filter before pagination and limits, using the caller's assignment and course policies.
create view public.active_assignments with (security_invoker = true) as
  select a.*, c.name as course_name, c.color as course_color from public.assignments a
  join public.courses c on c.id = a.course_id and c.user_id = a.user_id and c.canvas_host = a.canvas_host
  where c.archived_at is null;
revoke all on public.active_assignments from public, anon, authenticated, service_role;
grant select on public.active_assignments to authenticated, service_role;

drop function public.course_archive_reason(timestamptz, boolean, timestamptz, timestamptz, timestamptz);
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

create or replace function public.publish_canvas_sync(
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

commit;
