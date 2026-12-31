begin;

create or replace function public.publish_canvas_status() returns trigger language plpgsql as $$
begin
  update public.profiles set
    canvas_domain = new.canvas_host,
    canvas_connection_version = coalesce(new.connection_version, gen_random_uuid()),
    canvas_reconnect_required = coalesce(new.reconnect_required, false),
    last_synced_at = new.last_synced_at
  where id = coalesce(new.user_id, old.user_id);
  return null;
end;
$$;

alter table public.profiles drop column canvas_token;

commit;
