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
select dblink_disconnect('peer');
reset role;
delete from auth.users where id = :'student';
