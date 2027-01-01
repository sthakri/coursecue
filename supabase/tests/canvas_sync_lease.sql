-- Disposable local Postgres only. Run via psql -X -v ON_ERROR_STOP=1 with local socket auth.
create extension if not exists dblink;
select gen_random_uuid() as student, gen_random_uuid() as version \gset
insert into auth.users(id) values (:'student');
insert into public.profiles(id) values (:'student');
insert into public.canvas_connections(user_id, connection_version, canvas_host, encrypted_token)
  values (:'student', :'version', 'example.invalid', 'fixture');
select dblink_connect('peer', format('dbname=%L port=%s', current_database(), current_setting('port')));
select dblink_exec('peer', 'set role service_role');

begin;
set local role service_role;
select public.claim_canvas_sync(:'student', :'version', 'manual') as winner \gset
select dblink_send_query('peer', format('select public.claim_canvas_sync(%L,%L,''scheduled'')', :'student', :'version'));
do $$
begin
  for i in 1..100 loop
    if exists (select from pg_stat_activity where pg_backend_pid() = any(pg_blocking_pids(pid))) then return; end if;
    perform pg_sleep(0.01);
  end loop;
  raise exception 'Second session did not contend for the connection';
end $$;
commit;
select result as loser from dblink_get_result('peer') as response(result jsonb) \gset
select dblink_disconnect('peer');

set role service_role;
select :'winner'::jsonb as first_claim, :'loser'::jsonb as second_claim into temp claims;
do $$
declare
  first_run jsonb := (select first_claim from claims);
  student uuid := (select user_id from public.canvas_sync_state where lease_id = (first_run->>'lease_id')::uuid);
  version uuid := (first_run->>'connection_version')::uuid;
  takeover jsonb;
begin
  assert first_run->>'status' = 'claimed' and (select second_claim from claims) =
    jsonb_build_object('status','coalesced','run',first_run->>'run');
  assert not public.renew_canvas_sync(student, version, first_run->>'run', gen_random_uuid());
  update public.canvas_sync_state set lease_expires_at = clock_timestamp() where user_id = student;
  takeover := public.claim_canvas_sync(student, version, 'auto');
  assert takeover->>'status' = 'claimed' and (takeover->>'run')::bigint > (first_run->>'run')::bigint;
  assert not public.finish_canvas_sync_failure(student, version, first_run->>'run', (first_run->>'lease_id')::uuid, 'token_expired');
  assert public.renew_canvas_sync(student, version, takeover->>'run', (takeover->>'lease_id')::uuid);
  update public.canvas_connections set connection_version = gen_random_uuid() where user_id = student;
  assert not exists (select from public.canvas_sync_state where user_id = student);
  assert not public.renew_canvas_sync(student, version, takeover->>'run', (takeover->>'lease_id')::uuid);
  assert not public.finish_canvas_sync_failure(student, version, takeover->>'run', (takeover->>'lease_id')::uuid, 'token_expired');
  select connection_version into version from public.canvas_connections where user_id = student;
  takeover := public.claim_canvas_sync(student, version, 'manual');
  assert public.finish_canvas_sync_failure(student, version, takeover->>'run', (takeover->>'lease_id')::uuid, 'token_expired');
  assert (select reconnect_required from public.canvas_connections where user_id = student);
  assert (public.claim_canvas_sync(student, version, 'scheduled')->>'status') = 'ineligible';
end $$;
reset role;
delete from auth.users where id = :'student';
