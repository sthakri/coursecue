begin;

-- Validate before retiring the old key. PostgreSQL aborts on NULL (23502)
-- or duplicate identities (23505). Never discard an assignment to make it fit.
alter table public.assignments
  alter column canvas_host set not null,
  alter column canvas_course_id set not null,
  add constraint assignments_canvas_identity_key
    unique (user_id, canvas_host, canvas_course_id, canvas_assignment_id);

alter table public.assignments drop constraint assignments_user_id_canvas_assignment_id_key;

commit;
