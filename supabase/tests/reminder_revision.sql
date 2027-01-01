begin;
do $$
declare
  student uuid := gen_random_uuid();
  course uuid := gen_random_uuid();
  item uuid := gen_random_uuid();
  first_claim uuid;
  next_claim uuid;
begin
  insert into auth.users(id) values (student);
  insert into public.profiles(id) values (student);
  insert into public.courses(id, user_id, canvas_host, canvas_course_id, name, last_seen_at)
    values (course, student, 'one.invalid', 1, 'Math', now());
  insert into public.assignments(id, user_id, canvas_host, course_id, canvas_course_id,
    canvas_assignment_id, title, due_at, priority, estimated_minutes)
    values (item, student, 'one.invalid', course, 1, 1, 'Quiz', now() + interval '1 hour', 3, 45);
  insert into public.nudge_logs(user_id, assignment_id, nudge_type)
    values (student, item, '1h') returning id into strict first_claim;

  update public.assignments set due_at = due_at, title = 'Quiz 2' where id = item;
  insert into public.nudge_logs(user_id, assignment_id, nudge_type)
    values (student, item, '1h') on conflict do nothing;
  assert (select id = first_claim from public.nudge_logs where assignment_id = item);
  update public.assignments set due_at = due_at + interval '7 days' where id = item;
  assert (select reminder_revision = 1 and priority = 3 and estimated_minutes = 45
    from public.active_assignments where id = item);
  insert into public.nudge_logs(user_id, assignment_id, nudge_type, reminder_revision)
    values (student, item, '1h', 1) on conflict do nothing returning id into strict next_claim;
  assert next_claim <> first_claim;
  insert into public.nudge_logs(user_id, assignment_id, nudge_type, reminder_revision)
    values (student, item, '1h', 0), (student, item, '1h', 1) on conflict do nothing;
  assert (select id = next_claim from public.nudge_logs where assignment_id = item);
  update public.assignments set due_at = due_at - interval '7 days' where id = item;
  assert (select reminder_revision = 2 from public.active_assignments where id = item);
end;
$$;
rollback;
