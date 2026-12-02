begin;

create function public.tsuzuki_require_login_identity()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.email is null or new.email !~ '^[a-z0-9][a-z0-9_-]{2,31}@accounts[.]tsuzuki[.]invalid$' then
    raise exception 'Tsuzuki username registration requires a service identity' using errcode = '23514';
  end if;
  return new;
end;
$$;

revoke all on function public.tsuzuki_require_login_identity() from public, anon, authenticated;

create trigger tsuzuki_require_login_identity
  before insert on auth.users
  for each row execute function public.tsuzuki_require_login_identity();

commit;
