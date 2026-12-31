-- Browser roles can request status but cannot request credentials.
do $$
begin
  if not has_column_privilege('authenticated', 'public.profiles', 'canvas_domain', 'select')
    or has_table_privilege('authenticated', 'public.canvas_connections', 'select,insert,update,delete')
    or has_table_privilege('anon', 'public.canvas_connections', 'select,insert,update,delete') then
    raise exception 'Unsafe Canvas credential or status privileges';
  end if;
end;
$$;

-- Run on a disposable database. Roll back the synthetic account and its connection.
begin;
do $$
declare
  student uuid := gen_random_uuid();
  version uuid := gen_random_uuid();
  synced timestamptz := now();
begin
  if exists (select from information_schema.columns where table_schema = 'public'
      and table_name = 'profiles' and column_name like '%token%') then
    raise exception 'Unexpected token column on profiles';
  end if;
  insert into auth.users (id) values (student);
  insert into public.profiles (id) values (student);
  set local role service_role;
  insert into public.canvas_connections (user_id, canvas_host, encrypted_token, connection_version)
    values (student, 'example.invalid', 'fixture', version);
  if not exists (select from public.profiles where id = student and canvas_domain = 'example.invalid'
      and canvas_connection_version = version and not canvas_reconnect_required) then
    raise exception 'Connect failed to publish status';
  end if;
  update public.canvas_connections set reconnect_required = true, last_synced_at = synced
    where user_id = student;
  if not exists (select from public.profiles where id = student and canvas_reconnect_required
      and last_synced_at = synced and canvas_connection_version = version) then
    raise exception 'Sync failed to publish status';
  end if;
  delete from public.canvas_connections where user_id = student;
  if not exists (select from public.profiles where id = student and canvas_domain is null
      and not canvas_reconnect_required and last_synced_at is null and canvas_connection_version <> version) then
    raise exception 'Disconnect failed to reset status';
  end if;
end;
$$;
rollback;
