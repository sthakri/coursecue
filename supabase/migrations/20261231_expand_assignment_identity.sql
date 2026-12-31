begin;

alter table public.assignments
  add column canvas_host text,
  add column canvas_course_id bigint;

-- Resolve each source within the assignment owner, even when a host is unavailable.
update public.assignments a
set canvas_course_id = c.canvas_course_id,
    canvas_host = coalesce(nullif(trim(cc.canvas_host), ''), nullif(trim(p.canvas_domain), ''))
from public.courses c
left join public.canvas_connections cc on cc.user_id = c.user_id
left join public.profiles p on p.id = c.user_id
where c.id = a.course_id and c.user_id = a.user_id;

-- Report unresolved internal IDs without coursework or credentials.
select id as assignment_id, canvas_host is null as missing_host,
       canvas_course_id is null as missing_course
from public.assignments
where canvas_host is null or canvas_course_id is null;

commit;
