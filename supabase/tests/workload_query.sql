-- Empty disposable PostgreSQL only. Load schema.sql first, then run with psql -X -v ON_ERROR_STOP=1.
begin;
set local plpgsql.check_asserts = on;
set timezone = 'UTC';
-- Support both the current snapshot and the pre-migration schema.
drop index if exists public.assignments_visible_course_workload;
select setseed(0.31);
create temp table students as
  select i, md5('student' || i)::uuid as id from generate_series(1, 1000) i;
insert into auth.users(id) select id from students;
insert into public.profiles(id) select id from students;
insert into public.courses(user_id, canvas_host, canvas_course_id, name, archived_at)
  select id, 'campus' || i % 20 || '.invalid', n, 'Course ' || n,
    case when n > 6 then now() - interval '90 days' end
  from students cross join generate_series(1, 10) n;

-- Six current courses and four archived per student. Interleave owners like sync batches.
insert into public.assignments(id, user_id, course_id, canvas_host, canvas_course_id,
  canvas_assignment_id, title, due_at, updated_at, points_possible, is_completed, dismissed_at)
select md5(c.user_id::text || ':' || c.canvas_course_id || ':' || n)::uuid,
  c.user_id, c.id, c.canvas_host, c.canvas_course_id, n, 'Assignment ' || n,
  case when n % 16 <> 0 then current_date + time '23:59' +
    (floor(random() * 91) - case when c.archived_at is null then 30 else 210 end) * interval '1 day' end,
  now() - random() * interval '90 days', n * 5,
  random() < case when c.archived_at is null then 0.45 else 0.9 end,
  case when random() < 0.06 then now() end
from public.courses c cross join generate_series(1, 40) n;
analyze public.courses;
analyze public.assignments;
select count(*) as assignments, count(distinct user_id) as owners, count(distinct course_id) as courses,
  count(*) filter (where due_at is null) as undated from public.assignments;

select id as student from students where i = 1 \gset
set local role authenticated;
set local request.jwt.claim.sub = :'student';
-- Dashboard heatmap includes undated and overdue items. The stress route bounds its workload.
create temp view dashboard as
  select due_at from public.active_assignments
  where user_id = :'student' and not is_completed and dismissed_at is null order by id limit 500;
create temp view workload as
  select due_at from public.active_assignments
  where user_id = :'student' and not is_completed and dismissed_at is null and due_at is not null
    and due_at between now() and now() + interval '14 days' order by due_at;
create temp view assignment_list as
  select id, title, due_at, updated_at, points_possible, html_url, course_id, is_completed, course_name, course_color
  from public.active_assignments where user_id = :'student' and dismissed_at is null
    and (not is_completed or (is_completed and updated_at >= now() - interval '30 days'))
  order by due_at nulls last, id limit 500;
create temp view insights as
  select id, title, due_at, is_completed, course_id, points_possible from public.active_assignments
  where user_id = :'student' and dismissed_at is null order by id limit 500;

create temp view results as
  select 'dashboard' as query, jsonb_agg(d) as rows from dashboard d
  union all select 'workload', jsonb_agg(w) from workload w
  union all select 'assignment_list', jsonb_agg(a) from assignment_list a
  union all select 'insights', jsonb_agg(i) from insights i;
create temp table baseline as table results;
select query, jsonb_array_length(rows) from baseline;
-- Warm each query once per phase, then collect seven execution times with the default planner.
create function pg_temp.measure() returns table(query_name text, median_ms numeric) language plpgsql as $$
declare
  plan json;
  samples numeric[];
begin
  foreach query_name in array array['dashboard','workload','assignment_list','insights'] loop
    samples := '{}';
    for run in 0..7 loop
      execute format('explain (analyze, buffers, timing off, format json) table pg_temp.%I', query_name) into plan;
      if run > 0 then
        samples := array_append(samples, (plan->0->>'Execution Time')::numeric);
      end if;
    end loop;
    select percentile_disc(0.5) within group (order by ms) into median_ms from unnest(samples) ms;
    return next;
  end loop;
end;
$$;
\echo Before
select * from pg_temp.measure();
explain (analyze, buffers, timing off) table dashboard;
explain (analyze, buffers, timing off) table workload;
explain (analyze, buffers, timing off) table assignment_list;
explain (analyze, buffers, timing off) table insights;
reset role;
\ir ../migrations/20270110_workload_query.sql
select pg_size_pretty(pg_relation_size('public.assignments_visible_course_workload')) as index_size;
set local role authenticated;
\echo After
select * from pg_temp.measure();
explain (analyze, buffers, timing off) table dashboard;
explain (analyze, buffers, timing off) table workload;
explain (analyze, buffers, timing off) table assignment_list;
explain (analyze, buffers, timing off) table insights;
do $$
begin
  assert (select count(*) = 4 and bool_and(b.rows is not null and b.rows = r.rows)
    from baseline b join results r using (query)), 'Workload results changed';
  raise notice 'All four ordered results match, including duplicate deadlines and nulls';
end;
$$;
rollback;
