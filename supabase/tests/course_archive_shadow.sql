begin;
do $$
declare
  student uuid := gen_random_uuid();
  version uuid := gen_random_uuid();
  claim jsonb;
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
  assert public.course_archive_reason(now(), false, now() - interval '13 days', null, null) = 'within_grace';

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
    bool_and(is_active and archived_at is null) from public.courses where user_id = student);

  update public.courses set archived_at = now() where user_id = student and canvas_course_id = 1;
  perform public.publish_canvas_sync(student, version, claim->>'run', (claim->>'lease_id')::uuid, roster, '[]', false);
  assert (select archived_at is not null from public.courses where user_id = student and canvas_course_id = 1);
  claim := public.claim_canvas_sync(student, version, 'manual');
  perform public.publish_canvas_sync(student, version, claim->>'run', (claim->>'lease_id')::uuid, roster, '[]', false);
  assert (select archived_at is null and would_archive is false and archive_reason = 'in_roster'
    from public.courses where user_id = student and canvas_course_id = 1);
end $$;
rollback;
