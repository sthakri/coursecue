-- Match the active course join even when a dashboard row has no deadline.
create index assignments_visible_course_workload
  on public.assignments (user_id, course_id, is_completed, due_at)
  where dismissed_at is null;
