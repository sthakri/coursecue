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
  -- Old writers and the old conflict target must still work during expansion.
  insert into public.assignments (id, user_id, course_id, canvas_assignment_id) values (4, 1, 1, 43)
    on conflict (user_id, canvas_assignment_id) do nothing;
end;
$$;
