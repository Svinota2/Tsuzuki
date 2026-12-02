begin;

create table if not exists public.tsuzuki_library (
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  id integer not null check (id > 0),
  title text not null check (char_length(btrim(title)) between 1 and 500),
  poster text not null default '' check (char_length(poster) <= 2048 and (poster = '' or poster like 'https://%')),
  status text not null default 'planned' check (status in ('planned', 'watching', 'completed', 'on_hold', 'dropped')),
  watched integer not null default 0 check (watched between 0 and 100000),
  primary key (user_id, id)
);

alter table public.tsuzuki_library enable row level security;
revoke all on public.tsuzuki_library from public, anon, authenticated;
grant select, insert, update, delete on public.tsuzuki_library to authenticated;

drop policy if exists tsuzuki_owner on public.tsuzuki_library;
create policy tsuzuki_owner on public.tsuzuki_library
  for all to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

create or replace function public.tsuzuki_mark_episode(title_id integer, step integer)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if step is null or step not in (-1, 1) then
    raise exception 'Invalid episode increment';
  end if;
  update public.tsuzuki_library
    set watched = least(100000, greatest(0, watched + step))
    where user_id = (select auth.uid()) and id = title_id;
  if not found then raise exception 'Title not found'; end if;
end;
$$;

revoke all on function public.tsuzuki_mark_episode(integer, integer) from public, anon;
grant execute on function public.tsuzuki_mark_episode(integer, integer) to authenticated;

commit;
