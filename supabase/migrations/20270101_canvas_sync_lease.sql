begin;

create sequence public.canvas_sync_run_seq as bigint no cycle;
create table public.canvas_sync_state (
  user_id uuid primary key references public.canvas_connections(user_id) on delete cascade,
  connection_version uuid not null,
  issued_run bigint not null default 0,
  published_run bigint not null default 0 check (published_run between 0 and issued_run),
  published_count integer not null default 0 check (published_count >= 0),
  lease_id uuid,
  lease_expires_at timestamptz,
  check ((lease_id is null) = (lease_expires_at is null))
);
alter table public.canvas_sync_state enable row level security;
revoke all on public.canvas_sync_state, public.canvas_sync_run_seq from public, anon, authenticated;
grant select, insert, update, delete on public.canvas_sync_state to service_role;
grant usage on sequence public.canvas_sync_run_seq to service_role;

-- State is recreated lazily. The sequence survives rotation and disconnect.
create function public.reset_canvas_sync() returns trigger language plpgsql set search_path = '' as $$
begin
  delete from public.canvas_sync_state where user_id = new.user_id;
  return null;
end;
$$;
create trigger canvas_sync_rotation after update of connection_version on public.canvas_connections
  for each row when (old.connection_version is distinct from new.connection_version)
  execute function public.reset_canvas_sync();

create function public.claim_canvas_sync(p_user_id uuid, p_version uuid, p_source text)
returns jsonb language plpgsql set search_path = '' as $$
declare
  conn public.canvas_connections;
  state public.canvas_sync_state;
begin
  if p_source is null or p_source not in ('manual','auto','scheduled') then
    raise exception 'Invalid sync source';
  end if;
  select * into conn from public.canvas_connections
    where user_id = p_user_id and connection_version = p_version for update;
  if not found or (p_source = 'scheduled' and conn.reconnect_required) then
    return jsonb_build_object('status', 'ineligible');
  end if;
  insert into public.canvas_sync_state (user_id, connection_version)
    values (p_user_id, p_version) on conflict (user_id) do nothing;
  select * into strict state from public.canvas_sync_state
    where user_id = p_user_id and connection_version = p_version for update;
  if state.lease_expires_at > clock_timestamp() then
    return jsonb_build_object('status', 'coalesced', 'run', state.issued_run::text);
  end if;
  update public.canvas_sync_state set issued_run = nextval('public.canvas_sync_run_seq'),
    lease_id = gen_random_uuid(), lease_expires_at = clock_timestamp() + interval '120 seconds'
    where user_id = p_user_id returning * into state;
  return jsonb_build_object('status', 'claimed', 'run', state.issued_run::text,
    'lease_id', state.lease_id, 'canvas_host', conn.canvas_host,
    'connection_version', p_version, 'encrypted_token', conn.encrypted_token);
end;
$$;

create function public.renew_canvas_sync(p_user_id uuid, p_version uuid, p_run text, p_lease uuid)
returns boolean language plpgsql set search_path = '' as $$
begin
  perform from public.canvas_connections where user_id = p_user_id and connection_version = p_version for update;
  if not found then return false; end if;
  perform from public.canvas_sync_state where user_id = p_user_id for update;
  update public.canvas_sync_state set lease_expires_at = clock_timestamp() + interval '120 seconds'
    where user_id = p_user_id and connection_version = p_version and issued_run = p_run::bigint
      and lease_id = p_lease and lease_expires_at > clock_timestamp();
  return found;
end;
$$;

create function public.finish_canvas_sync_failure(p_user_id uuid, p_version uuid, p_run text, p_lease uuid, p_reason text)
returns boolean language plpgsql set search_path = '' as $$
begin
  perform from public.canvas_connections where user_id = p_user_id and connection_version = p_version for update;
  if not found then return false; end if;
  perform from public.canvas_sync_state where user_id = p_user_id for update;
  update public.canvas_sync_state set lease_id = null, lease_expires_at = null
    where user_id = p_user_id and connection_version = p_version and issued_run = p_run::bigint
      and lease_id = p_lease and lease_expires_at > clock_timestamp();
  if not found then return false; end if;
  if p_reason in ('token_expired','decrypt_failed') then
    update public.canvas_connections set reconnect_required = true, updated_at = clock_timestamp()
      where user_id = p_user_id;
  end if;
  return true;
end;
$$;

revoke execute on function public.reset_canvas_sync, public.claim_canvas_sync, public.renew_canvas_sync,
  public.finish_canvas_sync_failure from public, anon, authenticated;
grant execute on function public.claim_canvas_sync, public.renew_canvas_sync,
  public.finish_canvas_sync_failure to service_role;

commit;
