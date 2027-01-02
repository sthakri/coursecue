-- Disposable Postgres only, psql -X -v ON_ERROR_STOP=1 with local sockets.
create extension if not exists dblink;
select gen_random_uuid() as student, gen_random_uuid() as course \gset
insert into auth.users(id) values (:'student');
insert into public.profiles(id) values (:'student');
insert into public.courses(id, user_id, canvas_host, canvas_course_id, name) values (:'course', :'student', 'example.invalid', 1, 'Math');
insert into public.assignments(user_id, course_id, canvas_host, canvas_course_id, canvas_assignment_id, title)
  select :'student', :'course', 'example.invalid', 1, i, 'Quiz' from generate_series(1,2) i;
select dblink_connect('peer', format('dbname=%L port=%s', current_database(), current_setting('port')));
select dblink_exec('peer', 'set role service_role');
set role service_role;
select :'student'::uuid as student, array_agg(id) as items into temp fixture
  from public.assignments where user_id = :'student';
do $$
declare
  owner_id uuid := (select student from fixture);
  ids uuid[] := (select items from fixture);
  kind text;
  winner uuid;
  loser uuid;
  old_id uuid;
begin
  foreach kind in array array['productive_window','overdue'] loop
    old_id := null;
    for attempt in 1..3 loop
      if attempt > 1 then
        update public.nudge_logs set sent_at = now() - interval '25 hours'
          where user_id = owner_id and nudge_type = kind returning id into strict old_id;
        commit;
      end if;
      winner := public.claim_nudge(owner_id, ids[1], kind);
      assert winner is not null and winner is distinct from old_id;
      -- Also race different nearest assignments within the same student window.
      perform dblink_send_query('peer', format('select public.claim_nudge(%L,%L,%L)', owner_id,
        case when kind = 'productive_window' and attempt = 3 then ids[2] else ids[1] end, kind));
      for i in 1..100 loop
        exit when exists (select from pg_stat_activity where pg_backend_pid() = any(pg_blocking_pids(pid)));
        perform pg_sleep(0.01);
        if i = 100 then raise exception 'Expected contention for %', kind; end if;
      end loop;
      commit;
      select id into strict loser from dblink_get_result('peer') as result(id uuid);
      perform * from dblink_get_result('peer') as drained(id uuid);
      assert loser is null;
      assert (select count(*) = 1 and bool_and(id = winner) from public.nudge_logs
        where user_id = owner_id and nudge_type = kind);
    end loop;
  end loop;
end $$;
-- A crash leaves no evidence of whether the push service accepted the request.
do $$
declare
  owner_id uuid := (select student from fixture);
  item uuid := (select items[2] from fixture);
  stale uuid;
  winner uuid;
  other uuid;
  count_peer integer;
begin
  insert into public.nudge_logs(user_id, assignment_id, nudge_type)
    values (owner_id, item, '1h') returning id into strict stale;
  update public.nudge_logs set sent_at = clock_timestamp() - interval '6 minutes' where id = stale;
  commit;
  assert public.transition_nudges('check', array[stale]) = 0;
  assert public.transition_nudges('expire') = 1;
  perform dblink_send_query('peer', $query$select public.transition_nudges('expire')$query$);
  commit;
  select n into strict count_peer from dblink_get_result('peer') as result(n int);
  perform * from dblink_get_result('peer') as drained(n int);
  assert count_peer = 0;
  assert (select delivery_state = 'uncertain' from public.nudge_logs where id = stale);
  assert public.transition_nudges('release', array[stale]) = 0;
  assert public.transition_nudges('delivered', array[stale]) = 0;
  insert into public.nudge_logs(user_id, assignment_id, nudge_type)
    values (owner_id, item, '1h') on conflict do nothing;
  assert not found;

  -- A definite transient refusal allows a fresh winner. Race for that same slot.
  stale := public.claim_nudge(owner_id, item, 'overdue');
  assert stale is not null and public.transition_nudges('release', array[stale]) = 1;
  commit;
  winner := public.claim_nudge(owner_id, item, 'overdue');
  assert winner is not null and winner <> stale;
  perform dblink_send_query('peer', format('select public.claim_nudge(%L,%L,''overdue'')', owner_id, item));
  for i in 1..100 loop
    exit when exists (select from pg_stat_activity where pg_backend_pid() = any(pg_blocking_pids(pid)));
    perform pg_sleep(0.01);
    if i = 100 then raise exception 'Missing retry contention'; end if;
  end loop;
  commit;
  select id into strict other from dblink_get_result('peer') as result(id uuid);
  perform * from dblink_get_result('peer') as drained(id uuid);
  assert other is null and public.transition_nudges('release', array[stale]) = 0;
  assert public.transition_nudges('delivered', array[winner]) = 1;
  assert public.transition_nudges('release', array[winner]) = 0;
  assert public.claim_nudge(owner_id, item, 'overdue') is null;
  assert (select delivery_state = 'delivered' from public.nudge_logs where id = winner);
  raise notice 'Expired claim uncertain, replay suppressed, one retry winner, stale worker fenced, delivery retained';
end $$;
select dblink_disconnect('peer');
reset role;
delete from auth.users where id = :'student';
