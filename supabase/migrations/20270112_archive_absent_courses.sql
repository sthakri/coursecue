create or replace function public.course_archive_reason(
  evaluated_at timestamptz, in_roster boolean, end_at timestamptz, seen_at timestamptz, latest_due timestamptz,
  has_assignments boolean default false, has_undated boolean default false
) returns text language sql stable set search_path = '' as $$
  select case
    when in_roster then 'in_roster'
    when seen_at is null then case
      when latest_due > evaluated_at then 'future_due'
      when latest_due < evaluated_at - interval '14 days' then 'inactive'
      when not has_assignments and end_at < evaluated_at - interval '14 days' then 'ended'
      else 'never_seen'
    end
    when end_at is not null then
      case when end_at <= evaluated_at - interval '14 days' then 'ended' else 'within_grace' end
    when seen_at > evaluated_at - interval '45 days' then 'recent_sighting'
    when latest_due > evaluated_at then 'future_due'
    when latest_due >= evaluated_at - interval '30 days' then 'recent_deadline'
    else 'inactive'
  end;
$$;
