-- psql only, on an EMPTY disposable database. Stop if any application tables exist.
\set ON_ERROR_STOP on
create table public.assignments (
  id int primary key, user_id int, course_id int, canvas_assignment_id bigint,
  unique (user_id, canvas_assignment_id)
);
create table public.courses (id int primary key, user_id int, canvas_course_id bigint);
create table public.profiles (id int primary key, canvas_domain text);
create table public.canvas_connections (user_id int primary key, canvas_host text);

insert into public.courses values (1, 1, 7000000000), (2, 2, 7000000000), (3, 3, 333);
insert into public.profiles values (1, 'old.invalid'), (2, 'fallback.invalid');
insert into public.canvas_connections values (1, 'active.invalid');
insert into public.assignments values (1, 1, 1, 42), (2, 2, 2, 42), (3, 3, 3, -42);

\ir ../migrations/20261231_expand_assignment_identity.sql

do $$
begin
  if not exists (select from public.assignments where id = 1 and canvas_host = 'active.invalid'
      and canvas_course_id = 7000000000) then raise exception 'Connection should take precedence'; end if;
  if not exists (select from public.assignments where id = 2 and canvas_host = 'fallback.invalid'
      and canvas_course_id = 7000000000) then raise exception 'Profile fallback failed'; end if;
  if not exists (select from public.assignments where id = 3 and canvas_host is null
      and canvas_course_id = 333) then raise exception 'Missing host lost the course ID'; end if;
end;
$$;

-- Resolve the deliberately missing host before enforcing the contract.
update public.assignments set canvas_host = 'resolved.invalid' where id = 3;
\ir ../migrations/20261231_finalize_assignment_identity.sql

do $$
begin
  insert into public.assignments (id, user_id, course_id, canvas_assignment_id, canvas_host, canvas_course_id)
    values (4, 1, 4, 42, 'active.invalid', 200), (5, 1, 1, 42, 'other.invalid', 7000000000);
  insert into public.assignments (id, user_id, course_id, canvas_assignment_id, canvas_host, canvas_course_id)
    values (6, 1, 1, 42, 'active.invalid', 7000000000)
    on conflict (user_id, canvas_host, canvas_course_id, canvas_assignment_id)
    do update set course_id = excluded.course_id;

  if (select count(*) from public.assignments where user_id = 1 and canvas_assignment_id = 42) <> 3
     or not exists (select from public.assignments where id = 1 and user_id = 1) then
    raise exception 'Course, host, or replay did not preserve identity';
  end if;
  begin
    insert into public.assignments (id, user_id, course_id, canvas_assignment_id, canvas_course_id)
      values (7, 1, 1, 43, 100);
    raise exception 'Missing Canvas host accepted';
  exception when not_null_violation then null;
  end;
  begin
    insert into public.assignments (id, user_id, course_id, canvas_assignment_id, canvas_host)
      values (8, 1, 1, 44, 'active.invalid');
    raise exception 'Missing Canvas course accepted';
  exception when not_null_violation then null;
  end;
end;
$$;
