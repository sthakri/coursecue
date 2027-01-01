begin;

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

  insert into public.courses (user_id, canvas_course_id, name)
    select p_user_id, canvas_course_id, name from jsonb_to_recordset(p_courses)
      as c(canvas_course_id bigint, name text)
    on conflict (user_id, canvas_course_id) do update set name = excluded.name;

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
    left join public.courses c on c.user_id = p_user_id and c.canvas_course_id = item.canvas_course_id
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

commit;
