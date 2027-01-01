-- Disposable PostgreSQL only. Run after schema.sql with Supabase roles and grants:
-- psql -X -v ON_ERROR_STOP=1 -f supabase/tests/two_user_rls.sql
begin;
set local plpgsql.check_asserts = on;

do $$
declare
  students uuid[] := array[gen_random_uuid(), gen_random_uuid()];
  student uuid;
  peer uuid;
  version uuid;
  target record;
  visible uuid[];
  affected bigint;
  statement text;
  browser text;
  relation regclass;
  routine regprocedure;
begin
  insert into auth.users(id) select unnest(students);
  set local role service_role;
  foreach student in array students loop
    insert into public.profiles(id) values (student);
    insert into public.canvas_connections(user_id, canvas_host, encrypted_token)
      values (student, 'school.invalid', 'fixture') returning connection_version into strict version;
    assert public.claim_canvas_sync(student, version, 'manual')->>'status' = 'claimed';
    insert into public.courses(id, user_id, canvas_host, canvas_course_id, name)
      values (student, student, 'school.invalid', 1, 'Math');
    insert into public.assignments(id, user_id, course_id, canvas_host, canvas_course_id, canvas_assignment_id, title)
      values (student, student, student, 'school.invalid', 1, 1, 'Quiz');
    insert into public.push_subscriptions(user_id, endpoint, p256dh, auth)
      values (student, 'https://push.invalid/' || student, 'fixture', 'fixture');
    insert into public.productive_windows(user_id, day_of_week, hour_of_day, score)
      values (student, 1, 12, 0.5);
    assert public.claim_nudge(student, student, 'productive_window') is not null;
    insert into public.nudge_events(user_id, nudge_type) values (student, 'productive_window');
  end loop;
  assert (select count(*) = 2 from public.canvas_connections);
  assert (select count(*) = 2 from public.canvas_sync_state);
  assert (select count(*) = 2 from public.active_assignments);
  assert (select count(*) = 2 from public.nudge_logs);
  raise notice 'service_role claimed sync leases and nudges for both owners';
  reset role;

  -- Check effective ACLs, including PUBLIC, inherited grants and individual columns.
  foreach browser in array array['anon', 'authenticated'] loop
    perform set_config('request.jwt.claim.sub', case when browser = 'authenticated' then students[2]::text else '' end, true);
    execute format('set local role %I', browser);
    foreach relation in array array['public.canvas_connections'::regclass, 'public.canvas_sync_state'::regclass] loop
      assert not has_any_column_privilege(browser, relation, 'select,insert,update,references')
        and not has_table_privilege(browser, relation, 'delete,truncate,trigger'),
        format('%s has access to %s', browser, relation);
      begin
        execute format('select user_id from %s', relation);
        raise exception '% read %', browser, relation;
      exception when insufficient_privilege then null;
      end;
    end loop;
    foreach routine in array array['public.claim_nudge(uuid,uuid,text)'::regprocedure,
        'public.claim_canvas_sync(uuid,uuid,text)'::regprocedure] loop
      assert not has_function_privilege(browser, routine, 'execute'), format('%s can call %s', browser, routine);
    end loop;
    begin
      perform public.claim_canvas_sync(students[2], version, 'manual');
      raise exception '% called claim_canvas_sync', browser;
    exception when insufficient_privilege then null;
    end;
    begin
      perform public.claim_nudge(students[2], students[2], 'overdue');
      raise exception '% called claim_nudge', browser;
    exception when insufficient_privilege then null;
    end;
    raise notice '% denied private Canvas tables and claim RPCs', browser;
    reset role;
  end loop;

  foreach student in array students loop
    peer := case when student = students[1] then students[2] else students[1] end;
    perform set_config('request.jwt.claim.sub', student::text, true);
    set local role authenticated;
    assert auth.uid() = student;
    -- Owner edits must work even though the browser cannot update Canvas status.
    update public.profiles set timezone = 'UTC' where id = student;
    assert found, 'Owner profile update failed';

    for target in select * from (values
      ('profiles', 'id', 'timezone', 'insert into public.profiles(id) values ($1)'),
      ('courses', 'user_id', 'name',
        'insert into public.courses(user_id, canvas_host, canvas_course_id, name) values ($1, ''school.invalid'', 2, ''Lab'')'),
      ('assignments', 'user_id', 'title',
        'insert into public.assignments(user_id, course_id, canvas_host, canvas_course_id, canvas_assignment_id, title)
          values ($1, $1, ''school.invalid'', 1, 2, ''Exam'')'),
      ('active_assignments', 'user_id', null, null),
      ('push_subscriptions', 'user_id', 'endpoint',
        'insert into public.push_subscriptions(user_id, endpoint, p256dh, auth) values ($1, ''https://push.invalid/new'', ''k'', ''a'')'),
      ('productive_windows', 'user_id', 'score',
        'insert into public.productive_windows(user_id, day_of_week, hour_of_day, score) values ($1, 2, 9, 0.5)'),
      ('nudge_logs', 'user_id', 'sent_at',
        'insert into public.nudge_logs(user_id, nudge_type) values ($1, ''token_expired'')'),
      ('nudge_events', 'user_id', 'sent_at',
        'insert into public.nudge_events(user_id, nudge_type) values ($1, ''1h'')')
    ) as cases(tbl, owner_key, editable, forged_insert) loop
      execute format('select array_agg(%I) from public.%I', target.owner_key, target.tbl) into visible;
      assert visible is not distinct from array[student], format('Unexpected rows in %s', target.tbl);
      if target.tbl = 'active_assignments' then
        assert not has_table_privilege(current_user, 'public.active_assignments', 'insert,update,delete');
        continue;
      end if;

      -- RLS may hide rows from UPDATE/DELETE. Column restrictions may reject the statement outright.
      foreach statement in array array[
        format('update public.%I set %I = %I where %I = $1', target.tbl, target.editable, target.editable, target.owner_key),
        format('delete from public.%I where %I = $1', target.tbl, target.owner_key)
      ] loop
        begin
          execute statement using peer;
          get diagnostics affected = row_count;
          assert affected = 0, format('Peer write succeeded: %s', statement);
        exception when insufficient_privilege then null;
        end;
      end loop;
      begin
        execute target.forged_insert using peer;
        raise exception 'Forged insert succeeded on %', target.tbl;
      exception when insufficient_privilege then null;
      end;
    end loop;
    raise notice 'Authenticated owner % sees only own rows and cannot write peer rows', array_position(students, student);
    reset role;
  end loop;
end;
$$;
rollback;
