-- Disposable local Postgres, psql -X -v ON_ERROR_STOP=1. Two sessions use local sockets.
create extension if not exists dblink;
select gen_random_uuid() as student, gen_random_uuid() as version \gset
insert into auth.users(id) values (:'student');
insert into public.profiles(id) values (:'student');
insert into public.canvas_connections(user_id, connection_version, canvas_host, encrypted_token, reconnect_required)
  values (:'student', :'version', 'example.invalid', 'fixture', true);
set role service_role;
select :'student'::uuid as owner_id, :'version'::uuid as version_id into temp fixture;
do $$
declare
  student uuid := (select owner_id from fixture);
  version uuid := (select version_id from fixture);
  courses jsonb := '[{"canvas_course_id":1,"name":"Math","in_roster":true,"term_id":9}]';
  items jsonb := '[{"canvas_course_id":1,"canvas_assignment_id":7,"title":"Quiz","is_completed":true}]';
  first_run jsonb := public.claim_canvas_sync(student, version, 'manual');
  run text := first_run->>'run';
  lease uuid := (first_run->>'lease_id')::uuid;
  saved uuid;
  seen timestamptz;
  stamp timestamptz;
  writes bigint;
  next_claim jsonb;
begin
  assert not has_function_privilege('authenticated', 'public.publish_canvas_sync(uuid,uuid,text,uuid,jsonb,jsonb,boolean,text)', 'execute');
  begin
    perform public.publish_canvas_sync(student, version, run, gen_random_uuid(), courses, items, false);
    raise exception 'Wrong lease accepted';
  exception when raise_exception then assert sqlerrm = 'Stale Canvas sync';
  end;
  assert public.publish_canvas_sync(student, version, run, lease, courses, items, false, 'v2:fixture') = 1;
  select last_seen_at into strict seen from public.courses where user_id = student and canvas_host = 'example.invalid' and term_id = 9;
  assert seen is not null;
  select last_synced_at into strict stamp from public.canvas_connections where user_id = student
    and not reconnect_required and encrypted_token = 'v2:fixture';
  assert stamp is not null and (select last_synced_at from public.profiles where id = student) = stamp;
  assert (select lease_id is null and published_run = run::bigint from public.canvas_sync_state where user_id = student);
  update public.assignments set priority = 1, estimated_minutes = 40 where user_id = student returning id into strict saved;
  next_claim := public.claim_canvas_sync(student, version, 'manual');
  select sum(n_tup_ins+n_tup_upd+n_tup_del) into writes from pg_stat_xact_user_tables;
  assert public.publish_canvas_sync(student, version, run, lease, '[]', '[]', false) = 1;
  assert (select sum(n_tup_ins+n_tup_upd+n_tup_del) from pg_stat_xact_user_tables) = writes;
  begin
    perform public.publish_canvas_sync(student, version, next_claim->>'run', (next_claim->>'lease_id')::uuid,
      '[{"canvas_course_id":1,"name":"Changed"}]', '[{"canvas_course_id":1,"canvas_assignment_id":8}]', false);
    raise exception 'Missing title accepted';
  exception when not_null_violation then
    assert (select name = 'Math' from public.courses where user_id = student);
    assert (select last_synced_at = stamp from public.canvas_connections where user_id = student);
  end;
  begin
    perform public.publish_canvas_sync(student, version, next_claim->>'run', (next_claim->>'lease_id')::uuid,
      '[{"canvas_course_id":1,"name":"Changed"}]', items || '[{"canvas_course_id":2,"canvas_assignment_id":9,"title":"Orphan"}]'::jsonb, false);
    raise exception 'Missing course accepted';
  exception when not_null_violation then
    assert (select name = 'Math' from public.courses where user_id = student);
    assert (select last_synced_at = stamp from public.canvas_connections where user_id = student);
    assert (select published_run = run::bigint and lease_id = (next_claim->>'lease_id')::uuid from public.canvas_sync_state where user_id = student);
  end;
  items := jsonb_set(items, '{0,title}', '"Updated"');
  update public.canvas_connections set reconnect_required = true where user_id = student;
  items := items || '[{"canvas_course_id":1,"canvas_assignment_id":8,"title":"Lab"}]'::jsonb;
  assert public.publish_canvas_sync(student, version, next_claim->>'run', (next_claim->>'lease_id')::uuid,
    jsonb_set(courses, '{0,name}', '"   "'), items, true, 'v2:ignored') = 2;
  assert (select name = 'Math' and last_seen_at = seen from public.courses where user_id = student);
  assert (select last_synced_at = stamp and reconnect_required and encrypted_token = 'v2:fixture' from public.canvas_connections where user_id = student);
  assert (select title = 'Updated' and priority = 1 and estimated_minutes = 40 and is_completed from public.assignments where id = saved);
  begin
    perform public.publish_canvas_sync(student, version, run, lease, courses, items, false);
    raise exception 'Old run accepted';
  exception when raise_exception then assert sqlerrm = 'Stale Canvas sync';
  end;
  items := jsonb_set(items, '{0,is_completed}', 'false');
  items := jsonb_set(items, '{1,is_completed}', 'true');
  next_claim := public.claim_canvas_sync(student, version, 'manual');
  assert public.publish_canvas_sync(student, version, next_claim->>'run', (next_claim->>'lease_id')::uuid, courses, items, false) = 2;
  assert (select is_completed from public.assignments where id = saved);
  assert exists (select from public.assignments where user_id = student and canvas_assignment_id = 8 and is_completed and updated_at > now());
  next_claim := public.claim_canvas_sync(student, version, 'manual');
  update public.assignments set is_completed = false, updated_at = clock_timestamp() where user_id = student and canvas_assignment_id = 8;
  assert public.renew_canvas_sync(student, version, next_claim->>'run', (next_claim->>'lease_id')::uuid);
  assert public.publish_canvas_sync(student, version, next_claim->>'run', (next_claim->>'lease_id')::uuid, courses, items, false) = 2;
  assert exists (select from public.assignments where user_id = student and canvas_assignment_id = 8 and not is_completed);
  items := jsonb_set(items, '{0,title}', '"Hidden"');
  update public.assignments set dismissed_at = clock_timestamp() where id = saved;
  next_claim := public.claim_canvas_sync(student, version, 'manual');
  assert public.publish_canvas_sync(student, version, next_claim->>'run', (next_claim->>'lease_id')::uuid,
    courses, items, false) = 1;
  assert (select dismissed_at is not null and title = 'Updated' from public.assignments where id = saved);
  next_claim := public.claim_canvas_sync(student, version, 'manual');
  update public.canvas_sync_state set lease_expires_at = clock_timestamp() where user_id = student;
  begin
    perform public.publish_canvas_sync(student, version, next_claim->>'run', (next_claim->>'lease_id')::uuid, courses, items, false);
    raise exception 'Expired lease accepted';
  exception when raise_exception then assert sqlerrm = 'Stale Canvas sync';
  end;
end $$;
do $$
declare
  student uuid := (select owner_id from fixture);
  version uuid := (select version_id from fixture);
  claim jsonb := public.claim_canvas_sync(student, version, 'manual');
begin
  assert public.publish_canvas_sync(student, version, claim->>'run', (claim->>'lease_id')::uuid,
    '[{"canvas_course_id":3,"in_roster":true},{"canvas_course_id":4,"in_roster":false}]', '[]', false) = 0;
  assert exists (select from public.courses where user_id = student and canvas_course_id = 3 and last_seen_at is not null);
  assert exists (select from public.courses where user_id = student and canvas_course_id = 4 and last_seen_at is null);
  claim := public.claim_canvas_sync(student, version, 'manual');
  assert public.publish_canvas_sync(student, version, claim->>'run', (claim->>'lease_id')::uuid, '[]', '[]', false) = 0;
  assert (select count(*) = 3 and bool_and(is_active and archived_at is null) from public.courses where user_id = student);
end $$;
reset role;

-- Rotation holds the connection lock until the old publisher is demonstrably blocked.
select public.claim_canvas_sync(:'student', :'version', 'manual') as claim \gset
select dblink_connect('peer', format('dbname=%L port=%s', current_database(), current_setting('port')));
select dblink_exec('peer', 'set role service_role');
begin;
update public.canvas_connections set connection_version = gen_random_uuid() where user_id = :'student';
select dblink_send_query('peer', format(
  'select public.publish_canvas_sync(%L,%L,%L,%L,''[]'',''[]'',false)',
  :'student', :'version', :'claim'::jsonb->>'run', :'claim'::jsonb->>'lease_id'));
do $$
begin
  for i in 1..100 loop
    if exists (select from pg_stat_activity where pg_backend_pid() = any(pg_blocking_pids(pid))) then return; end if;
    perform pg_sleep(0.01);
  end loop;
  raise exception 'Publisher did not wait for rotation';
end $$;
commit;
select * from dblink_get_result('peer', false) as response(result integer);
do $$ begin assert dblink_error_message('peer') like '%Canvas connection changed%'; end $$;
select dblink_disconnect('peer');
delete from auth.users where id = :'student';
