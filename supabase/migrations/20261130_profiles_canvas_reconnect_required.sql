-- Store credential failures and guard late syncs after a token is replaced.
alter table public.profiles
  add column if not exists canvas_connection_version uuid not null default gen_random_uuid(),
  add column if not exists canvas_reconnect_required boolean not null default false;
