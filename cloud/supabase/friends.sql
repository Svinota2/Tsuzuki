-- ============================================================
-- Tsuzuki friends + profile avatars
-- Safe to run more than once (migration-style where possible).
-- Apply with the Supabase SQL Editor or Management API.
-- ============================================================
begin;

create table if not exists public.tsuzuki_profiles (
  user_id uuid primary key references auth.users(id) on delete cascade,
  login text not null,
  avatar text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint tsuzuki_profiles_login_len check (char_length(login) between 3 and 32),
  constraint tsuzuki_profiles_avatar check (avatar = '' or (avatar like 'data:image/%' and char_length(avatar) <= 220000))
);

create unique index if not exists tsuzuki_profiles_login_key on public.tsuzuki_profiles (lower(login));
create index if not exists tsuzuki_profiles_login_lookup on public.tsuzuki_profiles (lower(login));

alter table public.tsuzuki_profiles enable row level security;
revoke all on public.tsuzuki_profiles from public, anon, authenticated;

create table if not exists public.tsuzuki_friendships (
  id uuid primary key default gen_random_uuid(),
  requester uuid not null references public.tsuzuki_profiles(user_id) on delete cascade,
  addressee uuid not null references public.tsuzuki_profiles(user_id) on delete cascade,
  status text not null default 'pending' check (status in ('pending', 'accepted', 'declined')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint tsuzuki_friendships_self check (requester <> addressee),
  constraint tsuzuki_friendships_pair unique (requester, addressee)
);

create index if not exists tsuzuki_friendships_requester on public.tsuzuki_friendships (requester, status);
create index if not exists tsuzuki_friendships_addressee on public.tsuzuki_friendships (addressee, status);

alter table public.tsuzuki_friendships enable row level security;
revoke all on public.tsuzuki_friendships from public, anon, authenticated;

-- Existing accounts get a profile. New accounts are synced on first login.
insert into public.tsuzuki_profiles (user_id, login)
select id, split_part(email, '@', 1)
from auth.users
where email is not null
  and split_part(email, '@', 1) <> ''
  and split_part(email, '@', 1) ~ '^[A-Za-z0-9][A-Za-z0-9_-]{2,31}$'
on conflict (user_id) do nothing;

create or replace function public.tsuzuki_friends(
  p_action text,
  p_login text default null,
  p_id uuid default null,
  p_accept boolean default false,
  p_avatar text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  me uuid := auth.uid();
  my_login text;
  target uuid;
  target_login text;
  target_avatar text;
  rel text := 'none';
  request_id uuid;
  clean_login text;
  result jsonb;
begin
  if me is null then
    raise exception 'not authenticated';
  end if;

  select split_part(u.email, '@', 1) into my_login
  from auth.users u where u.id = me;

  if my_login is null or my_login = '' then
    raise exception 'profile unavailable';
  end if;

  insert into public.tsuzuki_profiles (user_id, login)
  values (me, my_login)
  on conflict (user_id) do update
    set login = excluded.login, updated_at = now();

  if p_action = 'sync' or p_action = 'list' then
    if p_action = 'sync' then
      return jsonb_build_object('ok', true, 'login', my_login);
    end if;

    return jsonb_build_object(
      'ok', true,
      'me', jsonb_build_object(
        'login', my_login,
        'avatar', coalesce((select avatar from public.tsuzuki_profiles where user_id = me), '')
      ),
      'friends', coalesce((
        select jsonb_agg(jsonb_build_object(
          'login', p.login,
          'avatar', p.avatar,
          'since', f.updated_at
        ) order by lower(p.login))
        from public.tsuzuki_friendships f
        join public.tsuzuki_profiles p on p.user_id = case
          when f.requester = me then f.addressee else f.requester end
        where f.status = 'accepted' and (f.requester = me or f.addressee = me)
      ), '[]'::jsonb),
      'incoming', coalesce((
        select jsonb_agg(jsonb_build_object(
          'id', f.id,
          'login', p.login,
          'avatar', p.avatar,
          'at', f.created_at
        ) order by f.created_at desc)
        from public.tsuzuki_friendships f
        join public.tsuzuki_profiles p on p.user_id = f.requester
        where f.status = 'pending' and f.addressee = me
      ), '[]'::jsonb),
      'outgoing', coalesce((
        select jsonb_agg(jsonb_build_object(
          'id', f.id,
          'login', p.login,
          'avatar', p.avatar,
          'at', f.created_at
        ) order by f.created_at desc)
        from public.tsuzuki_friendships f
        join public.tsuzuki_profiles p on p.user_id = f.addressee
        where f.status = 'pending' and f.requester = me
      ), '[]'::jsonb)
    );
  end if;

  if p_action = 'avatar' then
    if p_avatar is null or p_avatar = '' then
      update public.tsuzuki_profiles set avatar = '', updated_at = now() where user_id = me;
      return jsonb_build_object('ok', true, 'avatar', '');
    end if;
    if p_avatar not like 'data:image/%' or char_length(p_avatar) > 220000 then
      raise exception 'invalid avatar';
    end if;
    update public.tsuzuki_profiles set avatar = p_avatar, updated_at = now() where user_id = me;
    return jsonb_build_object('ok', true, 'avatar', p_avatar);
  end if;

  clean_login := lower(btrim(coalesce(p_login, '')));
  if clean_login !~ '^[a-z0-9][a-z0-9_-]{2,31}$' then
    raise exception 'invalid login';
  end if;

  if p_action = 'find' then
    select pr.user_id, pr.login, pr.avatar
      into target, target_login, target_avatar
    from public.tsuzuki_profiles pr
    where lower(pr.login) = clean_login
    limit 1;

    if target is null then
      return jsonb_build_object('ok', true, 'found', false);
    end if;
    if target = me then
      return jsonb_build_object('ok', true, 'found', false, 'self', true);
    end if;

    select case
             when f.status = 'accepted' then 'friend'
             when f.status = 'pending' and f.requester = me then 'outgoing'
             when f.status = 'pending' then 'incoming'
             else 'none'
           end,
           f.id
      into rel, request_id
    from public.tsuzuki_friendships f
    where (f.requester = me and f.addressee = target)
       or (f.requester = target and f.addressee = me)
    limit 1;

    return jsonb_build_object(
      'ok', true, 'found', true,
      'login', target_login, 'avatar', target_avatar,
      'relation', coalesce(rel, 'none'),
      'request_id', request_id
    );
  end if;

  select pr.user_id, pr.login
    into target, target_login
  from public.tsuzuki_profiles pr
  where lower(pr.login) = clean_login
  limit 1;

  if target is null then
    return jsonb_build_object('ok', false, 'error', 'user_not_found');
  end if;
  if target = me then
    return jsonb_build_object('ok', false, 'error', 'self');
  end if;

  if p_action = 'request' then
    select f.id, f.status into request_id, rel
    from public.tsuzuki_friendships f
    where (f.requester = me and f.addressee = target)
       or (f.requester = target and f.addressee = me)
    limit 1;

    if rel = 'accepted' then
      return jsonb_build_object('ok', false, 'error', 'already_friends');
    end if;

    if rel = 'pending' and request_id is not null then
      -- If they already sent us a request, accept it instead of creating a duplicate.
      update public.tsuzuki_friendships
        set status = 'accepted', updated_at = now()
        where id = request_id and addressee = me and status = 'pending'
        returning id into request_id;
      if request_id is not null then
        return jsonb_build_object('ok', true, 'accepted', true, 'request_id', request_id);
      end if;
    end if;

    if request_id is not null then
      update public.tsuzuki_friendships
        set requester = me, addressee = target, status = 'pending', created_at = now(), updated_at = now()
        where id = request_id;
      return jsonb_build_object('ok', true, 'request_id', request_id);
    end if;

    insert into public.tsuzuki_friendships (requester, addressee)
    values (me, target)
    returning id into request_id;
    return jsonb_build_object('ok', true, 'request_id', request_id);
  end if;

  if p_action = 'respond' then
    if p_id is null then raise exception 'request id required'; end if;
    update public.tsuzuki_friendships
      set status = case when p_accept then 'accepted' else 'declined' end,
          updated_at = now()
      where id = p_id and addressee = me and status = 'pending'
      returning id into request_id;
    if request_id is null then
      return jsonb_build_object('ok', false, 'error', 'request_not_found');
    end if;
    return jsonb_build_object('ok', true, 'accepted', p_accept);
  end if;

  if p_action = 'remove' then
    delete from public.tsuzuki_friendships
    where ((requester = me and addressee = target) or (requester = target and addressee = me));
    return jsonb_build_object('ok', true);
  end if;

  raise exception 'unknown action';
end;
$$;

revoke all on function public.tsuzuki_friends(text, text, uuid, boolean, text) from public, anon;
grant execute on function public.tsuzuki_friends(text, text, uuid, boolean, text) to authenticated;

commit;
