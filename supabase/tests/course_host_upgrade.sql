-- psql on a disposable database immediately after the lifecycle expansion.
\set ON_ERROR_STOP on
select gen_random_uuid() as student, gen_random_uuid() as legacy \gset
select :'legacy'::uuid as parent into temp evidence;
insert into auth.users(id) values (:'student');
insert into public.courses(id, user_id, canvas_course_id, name) values (:'legacy', :'student', 1, 'Shared');
insert into public.assignments(user_id, course_id, canvas_host, canvas_course_id, canvas_assignment_id, title)
  values (:'student', :'legacy', 'one.invalid', 1, 7, 'One'), (:'student', :'legacy', 'two.invalid', 1, 7, 'Two');

-- Expect a migration error and transaction rollback. A guessed host must fail this test.
\set ON_ERROR_STOP off
\ir ../migrations/20270105_course_host_identity.sql
\set ON_ERROR_STOP on
do $$ begin assert (select canvas_host is null from public.courses where id = (select parent from evidence)); end $$;

-- With a single source the very same migration must succeed.
delete from public.assignments where user_id = :'student' and canvas_host = 'two.invalid';
\ir ../migrations/20270105_course_host_identity.sql
do $$ begin assert (select canvas_host = 'one.invalid' from public.courses where id = (select parent from evidence)); end $$;
delete from auth.users where id = :'student';
