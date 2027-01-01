begin;
do $$
declare
  student uuid := gen_random_uuid();
  version uuid := gen_random_uuid();
  claim jsonb;
  archived_item uuid;
  roster jsonb := '[{"canvas_course_id":1,"in_roster":true}]';
begin
  insert into auth.users(id) values (student);
  insert into public.profiles(id) values (student);
  insert into public.canvas_connections(user_id, connection_version, canvas_host, encrypted_token)
    values (student, version, 'one.invalid', 'fixture');
  insert into public.courses(user_id, canvas_host, canvas_course_id, name, last_seen_at, term_end_at)
    select student, 'one.invalid', i, 'Math', now() - interval '46 days',
      case i when 1 then now() - interval '14 days' when 2 then now() - interval '13 days' end
    from generate_series(1, 5) i;

  update public.courses set enrollments = '[{"end_at":"2000-01-01T00:00:00Z"},{"end_at":"2099-01-01T00:00:00Z"}]',
    course_end_at = now() - interval '90 days' where user_id = student and canvas_course_id = 2;
  assert public.course_archive_reason(now(), false, now() - interval '13 days', now(), null) = 'within_grace';

  claim := public.claim_canvas_sync(student, version, 'manual');
  perform public.publish_canvas_sync(student, version, claim->>'run', (claim->>'lease_id')::uuid, '[]', '[]', true);
  assert not exists (select from public.courses where user_id = student and would_archive is not null);

  claim := public.claim_canvas_sync(student, version, 'manual');
  perform public.publish_canvas_sync(student, version, claim->>'run', (claim->>'lease_id')::uuid, '[]',
    jsonb_build_array(
      jsonb_build_object('canvas_course_id',4,'canvas_assignment_id',1,'title','Future','due_at',now()+interval '1 day'),
      jsonb_build_object('canvas_course_id',5,'canvas_assignment_id',2,'title','Past','due_at',now()-interval '29 days')
    ), false);
  assert (select array_agg(archive_reason order by canvas_course_id) =
    array['ended','within_grace','inactive','future_due','recent_deadline'] and
    array_agg(would_archive order by canvas_course_id) = array[true,false,true,false,false] and
    bool_and(is_active and (archived_at is not null) = would_archive) from public.courses where user_id = student);


  perform public.publish_canvas_sync(student, version, claim->>'run', (claim->>'lease_id')::uuid, roster, '[]', false);
  assert (select archived_at is not null from public.courses where user_id = student and canvas_course_id = 1);
  claim := public.claim_canvas_sync(student, version, 'manual');
  perform public.publish_canvas_sync(student, version, claim->>'run', (claim->>'lease_id')::uuid, roster, '[]', false);
  assert (select archived_at is null and would_archive is false and archive_reason = 'in_roster'
    from public.courses where user_id = student and canvas_course_id = 1);
  -- Legacy fall imports may have no roster timestamp. Keep undated work and future deadlines.
  insert into public.courses(user_id, canvas_host, canvas_course_id, name, term_end_at)
    select student, 'one.invalid', i, 'Fall', now() - interval '100 days' from generate_series(6, 10) i;
  insert into public.assignments(user_id, canvas_host, course_id, canvas_course_id, canvas_assignment_id, title, due_at)
    select student, canvas_host, id, canvas_course_id, 10, 'Fall work', case canvas_course_id
      when 7 then now() + interval '2 days' when 9 then null else now() - interval '60 days' end
    from public.courses where user_id = student and canvas_course_id in (6,7,9,10);
  roster := '[{"canvas_course_id":10,"in_roster":true}]';
  claim := public.claim_canvas_sync(student, version, 'manual');
  perform public.publish_canvas_sync(student, version, claim->>'run', (claim->>'lease_id')::uuid, roster, '[]', false);
  assert (select array_agg(archived_at is not null order by canvas_course_id) = array[true,false,true,false,false]
    from public.courses where user_id = student and canvas_course_id >= 6);
  assert (select count(*) = 4 from public.assignments where user_id = student and canvas_course_id >= 6);
  assert (select count(*) = 3 from public.active_assignments where user_id = student and canvas_course_id >= 6);
  -- Dashboard overdue query should count only the old work still on the roster.
  assert (select count(*) = 1 and min(canvas_course_id) = 10 from public.active_assignments
    where user_id = student and not is_completed and dismissed_at is null and due_at < now() and canvas_course_id >= 6);
  select id into strict archived_item from public.assignments where user_id = student and canvas_course_id = 6;
  assert public.claim_nudge(student, archived_item, 'overdue') is null;
  assert public.claim_nudge(student, archived_item, 'productive_window') is null;
  insert into public.nudge_logs(user_id, assignment_id, nudge_type) values (student, archived_item, '1h');
  assert not exists (select from public.nudge_logs where user_id = student and assignment_id = archived_item);

  -- A stale deadline must not hide the undated work already in legacy course 9.
  insert into public.assignments(user_id, canvas_host, course_id, canvas_course_id, canvas_assignment_id, title, due_at)
    select student, canvas_host, id, canvas_course_id, 11, 'Old deadline', now() - interval '60 days'
    from public.courses where user_id = student and canvas_course_id = 9;
  claim := public.claim_canvas_sync(student, version, 'manual');
  perform public.publish_canvas_sync(student, version, claim->>'run', (claim->>'lease_id')::uuid,
    '[{"canvas_course_id":6,"in_roster":true}]', '[]', false);
  assert (select archived_at is null and would_archive is false from public.courses
    where user_id = student and canvas_course_id = 9);
  assert (select count(*) = 2 from public.active_assignments where user_id = student and canvas_course_id = 9);
  assert exists (select from public.active_assignments where user_id = student and id = archived_item);
  assert public.claim_nudge(student, archived_item, 'overdue') is not null;
end $$;
rollback;
