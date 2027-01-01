begin;

alter table public.canvas_connections add column canvas_user_id bigint check (canvas_user_id > 0);

-- Protect concurrent first connects and legacy bindings that both read an unbound row.
create function public.guard_canvas_account() returns trigger language plpgsql set search_path = '' as $$
begin
  if old.canvas_host = new.canvas_host and old.canvas_user_id is not null
      and old.canvas_user_id is distinct from new.canvas_user_id then
    raise sqlstate 'PT409' using message = 'Disconnect Canvas first to switch accounts.';
  end if;
  return new;
end;
$$;
create trigger guard_canvas_account before update of canvas_user_id, canvas_host on public.canvas_connections
  for each row execute function public.guard_canvas_account();

commit;
