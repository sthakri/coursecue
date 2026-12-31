begin;

-- Keep owner SELECT. Trigger workers write with service_role.
drop policy if exists "nudge_logs: owner insert" on public.nudge_logs;
drop policy if exists "nudge_logs: owner update" on public.nudge_logs;
drop policy if exists "nudge_logs: owner delete" on public.nudge_logs;

-- Include the owner in each reference, even for writers that bypass RLS.
-- The existing id primary keys guarantee uniqueness of these pairs.
alter table public.courses add unique (user_id, id);

alter table public.assignments
  add unique (user_id, id),
  drop constraint assignments_course_id_fkey,
  add constraint assignments_course_id_fkey foreign key (user_id, course_id)
    references public.courses(user_id, id) on delete cascade;

-- Default MATCH SIMPLE allows token-expired claims without an assignment.
alter table public.nudge_logs
  drop constraint nudge_logs_assignment_id_fkey,
  add constraint nudge_logs_assignment_id_fkey foreign key (user_id, assignment_id)
    references public.assignments(user_id, id) on delete cascade;

commit;
