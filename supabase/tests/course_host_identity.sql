-- Disposable Postgres, psql -X -v ON_ERROR_STOP=1. Exercise the real claim and publish RPCs.
begin;
select gen_random_uuid() as student \gset
insert into auth.users(id) values (:'student');
insert into public.profiles(id) values (:'student');
insert into public.canvas_connections(user_id, canvas_host, encrypted_token)
  values (:'student', 'one.invalid', 'fixture');
set local role service_role;
select :'student'::uuid as student into temp identity_fixture;
do $$
declare
  owner_id uuid := (select student from identity_fixture);
  version uuid;
  claim jsonb;
  first_course uuid;
begin
  for i in 1..3 loop
    update public.canvas_connections set connection_version = gen_random_uuid(),
      canvas_host = case when i = 1 then 'one.invalid' else 'two.invalid' end
      where user_id = owner_id returning connection_version into strict version;
    claim := public.claim_canvas_sync(owner_id, version, 'manual');
    assert public.publish_canvas_sync(owner_id, version, claim->>'run', (claim->>'lease_id')::uuid,
      jsonb_build_array(jsonb_build_object('canvas_course_id', 1, 'in_roster', true, 'name', 'Math ' || i)),
      '[{"canvas_course_id":1,"canvas_assignment_id":7,"title":"Quiz"}]', false) = 1;
  end loop;
  select id into strict first_course from public.courses
    where user_id = owner_id and canvas_host = 'one.invalid' and canvas_course_id = 1 and name = 'Math 1';
  assert exists (select from public.courses where user_id = owner_id and canvas_host = 'two.invalid'
    and canvas_course_id = 1 and name = 'Math 3' and id <> first_course);
  assert (select count(*) = 2 and bool_and(c.canvas_host = a.canvas_host)
    from public.assignments a join public.courses c on c.id = a.course_id
    where a.user_id = owner_id and a.canvas_course_id = 1 and a.canvas_assignment_id = 7);
  begin
    update public.assignments set course_id = first_course where user_id = owner_id and canvas_host = 'two.invalid';
    raise exception 'Accepted a cross-host parent';
  exception when foreign_key_violation then null;
  end;
end $$;
rollback;
