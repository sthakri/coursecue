begin;

-- Pre-cutover rows cannot prove provider acceptance. Keep them suppressing replays.
alter table public.nudge_logs add column delivery_state text not null default 'uncertain'
  check (delivery_state in ('claimed','delivered','uncertain','rejected'));
alter table public.nudge_logs alter column delivery_state set default 'claimed';
create index nudge_pending_expiry on public.nudge_logs(sent_at) where delivery_state = 'claimed';

-- Each new slot ID starts a five-minute lease on the database clock.
create function public.start_nudge_lease() returns trigger language plpgsql set search_path = '' as $$
begin
  if new.nudge_type = 'token_expired' then
    perform from public.profiles where id = new.user_id for no key update;
    if exists (select from public.nudge_logs where user_id = new.user_id and nudge_type = new.nudge_type
      and sent_at >= clock_timestamp() - interval '72 hours') then return null; end if;
  end if;
  new.delivery_state := 'claimed';
  new.sent_at := clock_timestamp();
  return new;
end;
$$;
create trigger start_nudge_lease before insert or update of id on public.nudge_logs
  for each row execute function public.start_nudge_lease();

-- Expiry transfers only the right to record uncertainty, never the right to send.
create function public.transition_nudges(action text, ids uuid[] default null)
returns integer language plpgsql security invoker set search_path = '' as $$
declare
  affected integer;
begin
  if action = 'expire' then
    update public.nudge_logs set delivery_state = 'uncertain'
      where delivery_state = 'claimed' and sent_at <= clock_timestamp() - interval '5 minutes';
  elsif action = 'release' then
    delete from public.nudge_logs where id = any(ids) and delivery_state = 'claimed'
      and sent_at > clock_timestamp() - interval '5 minutes';
  elsif action in ('check','delivered','uncertain','rejected') then
    update public.nudge_logs set delivery_state = case when action = 'check' then 'claimed' else action end
      where id = any(ids) and delivery_state = 'claimed' and sent_at > clock_timestamp() - interval '5 minutes';
  else
    raise exception 'Invalid nudge transition';
  end if;
  get diagnostics affected = row_count;
  return affected;
end;
$$;
revoke execute on function public.transition_nudges from public, anon, authenticated;
grant execute on function public.transition_nudges to service_role;

commit;
