-- Run on a disposable local Supabase database after migration or snapshot setup.
begin;
-- Grant table access explicitly so the tests exercise RLS even on restrictive projects.
grant select, insert, update, delete on public.nudge_logs to authenticated, service_role;
grant select, insert, update on public.assignments to authenticated;

do $$
declare
  student uuid := gen_random_uuid();
  other_student uuid := gen_random_uuid();
  course uuid := gen_random_uuid();
  other_course uuid := gen_random_uuid();
  assignment uuid := gen_random_uuid();
begin
  assert not has_function_privilege('authenticated','public.transition_nudges(text,uuid[])','execute');
  assert not has_function_privilege('anon','public.transition_nudges(text,uuid[])','execute');
  insert into auth.users (id) values (student), (other_student);
  insert into public.profiles (id) values (student), (other_student);
  insert into public.courses (id, user_id, canvas_host, canvas_course_id, name)
    values (course, student, 'school.invalid', 1, 'A'), (other_course, other_student, 'school.invalid', 1, 'B');

  perform set_config('request.jwt.claim.sub', student::text, true);
  set local role authenticated;
  insert into public.assignments (id, user_id, course_id, canvas_host, canvas_course_id, canvas_assignment_id, title)
    values (assignment, student, course, 'school.invalid', 1, 1, 'Work');
  begin
    insert into public.assignments (user_id, course_id, canvas_host, canvas_course_id, canvas_assignment_id, title)
      values (student, other_course, 'school.invalid', 1, 2, 'Invalid');
    raise exception 'Cross-owner assignment insert succeeded';
  exception when foreign_key_violation then null;
  end;
  begin
    update public.assignments set course_id = other_course where id = assignment;
    raise exception 'Cross-owner course change succeeded';
  exception when foreign_key_violation then null;
  end;

  reset role;
  set local role service_role;
  insert into public.nudge_logs (user_id, assignment_id, nudge_type)
    values (student, assignment, '1h'), (other_student, null, 'token_expired')
    on conflict (user_id, assignment_id, nudge_type) do update set sent_at = excluded.sent_at;
  begin
    insert into public.nudge_logs (user_id, assignment_id, nudge_type)
      values (other_student, assignment, '6h');
    -- A foreign deadline is suppressed before the composite FK runs.
    if found then raise exception 'Cross-owner deadline accepted'; end if;
    insert into public.nudge_logs(user_id, assignment_id, nudge_type)
      values (other_student, assignment, 'overdue');
    raise exception 'Cross-owner worker claim succeeded';
  exception when foreign_key_violation then null;
  end;

  reset role;
  set local role authenticated;
  if (select count(*) from public.nudge_logs) <> 1
     or not exists (select from public.nudge_logs where assignment_id = assignment) then
    raise exception 'Expected only the signed-in owner claim';
  end if;
  begin
    insert into public.nudge_logs (user_id, assignment_id, nudge_type)
      values (student, assignment, '6h');
    raise exception 'Owner insert succeeded';
  exception when insufficient_privilege then null;
  end;
  update public.nudge_logs set nudge_type = '12h' where assignment_id = assignment;
  if found then raise exception 'Owner update succeeded'; end if;
  delete from public.nudge_logs where assignment_id = assignment;
  if found then raise exception 'Owner delete succeeded'; end if;

  reset role;
  set local role service_role;
  delete from public.nudge_logs where user_id = other_student and assignment_id is null;
  if not found then raise exception 'Worker cleanup failed'; end if;
  reset role;
  delete from public.courses where id = course;
  if exists (select from public.nudge_logs where assignment_id = assignment) then
    raise exception 'Course deletion did not cascade through assignments';
  end if;
end;
$$;
rollback;
