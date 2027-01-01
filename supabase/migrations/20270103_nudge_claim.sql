begin;

-- The productive cooldown spans assignments. Serialize on the owner before
-- reading history so workers choosing different nearest assignments also compete.
create function public.claim_nudge(p_user_id uuid, p_assignment_id uuid, p_type text)
returns uuid language plpgsql security invoker set search_path = '' as $$
declare
  cooldown interval := interval '24 hours';
  claimed uuid;
begin
  if p_assignment_id is null or p_type is null or p_type not in ('productive_window', 'overdue') then
    raise exception 'Invalid nudge claim';
  end if;
  if p_type = 'productive_window' then
    select case when nudge_frequency = 'aggressive' then interval '4 hours' else interval '20 hours' end
      into strict cooldown from public.profiles where id = p_user_id for no key update;
    if exists (select from public.nudge_logs where user_id = p_user_id and nudge_type = p_type
      and sent_at >= clock_timestamp() - cooldown) then return null; end if;
  end if;

  -- A fresh ID fences a late release by the previous winner.
  insert into public.nudge_logs as history (user_id, assignment_id, nudge_type, sent_at)
    values (p_user_id, p_assignment_id, p_type, clock_timestamp())
    on conflict (user_id, assignment_id, nudge_type) do update
      set sent_at = excluded.sent_at, id = excluded.id
      where history.sent_at < excluded.sent_at - cooldown
    returning id into claimed;
  return claimed;
end;
$$;
revoke execute on function public.claim_nudge from public, anon, authenticated;
grant execute on function public.claim_nudge to service_role;

commit;
