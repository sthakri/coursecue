-- Browser roles can request status but cannot request either credential.
do $$
begin
  if not has_column_privilege('authenticated', 'public.profiles', 'canvas_domain', 'select')
    or has_column_privilege('authenticated', 'public.profiles', 'canvas_token', 'select')
    or has_column_privilege('anon', 'public.profiles', 'canvas_token', 'select')
    or has_table_privilege('authenticated', 'public.canvas_connections', 'select,insert,update,delete')
    or has_table_privilege('anon', 'public.canvas_connections', 'select,insert,update,delete') then
    raise exception 'Unsafe Canvas credential or status privileges';
  end if;
end;
$$;
