begin;

create table public.canvas_connections (
  user_id uuid primary key references auth.users(id) on delete cascade,
  canvas_host text not null,
  encrypted_token text not null,
  connection_version uuid not null default gen_random_uuid(),
  reconnect_required boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  last_synced_at timestamptz
);
alter table public.canvas_connections enable row level security;
revoke all on public.canvas_connections from public, anon, authenticated;
grant select, insert, update, delete on public.canvas_connections to service_role;

-- Table grants override column restrictions. Expose only safe status and preferences.
revoke select, insert, update on public.profiles from public, anon, authenticated;
grant select (id, canvas_domain, canvas_reconnect_required, last_synced_at, timezone,
  onboarding_complete, created_at, updated_at, quiet_hours_start, quiet_hours_end,
  nudge_frequency, stress_threshold, nudge_paused_until) on public.profiles to authenticated;
grant update (timezone, onboarding_complete, updated_at, quiet_hours_start, quiet_hours_end,
  nudge_frequency, stress_threshold, nudge_paused_until) on public.profiles to authenticated;

insert into public.canvas_connections
  (user_id, canvas_host, encrypted_token, connection_version, reconnect_required, last_synced_at)
select id, canvas_domain, canvas_token, canvas_connection_version, canvas_reconnect_required, last_synced_at
from public.profiles where canvas_token is not null;

update public.profiles set canvas_domain = null, canvas_reconnect_required = false
where canvas_token is null and canvas_domain is not null;

-- Publish status in the same transaction. Retire legacy copies on rotation or disconnect.
create function public.publish_canvas_status() returns trigger language plpgsql as $$
begin
  update public.profiles set
    canvas_domain = new.canvas_host,
    canvas_connection_version = coalesce(new.connection_version, gen_random_uuid()),
    canvas_reconnect_required = coalesce(new.reconnect_required, false),
    last_synced_at = new.last_synced_at,
    canvas_token = case when canvas_connection_version = new.connection_version then canvas_token end
  where id = coalesce(new.user_id, old.user_id);
  return null;
end;
$$;
create trigger canvas_status after insert or update or delete on public.canvas_connections
  for each row execute function public.publish_canvas_status();

commit;
