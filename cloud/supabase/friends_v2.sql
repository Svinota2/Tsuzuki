-- ============================================================
-- Tsuzuki friends v2: friend library, achievements, privacy
-- Run this AFTER friends.sql. Safe to run more than once.
-- ============================================================
begin;

alter table public.tsuzuki_profiles
  add column if not exists library_visibility text not null default 'friends';
alter table public.tsuzuki_profiles
  add column if not exists achievements jsonb not null default '[]'::jsonb;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'tsuzuki_profiles_library_visibility'
      and conrelid = 'public.tsuzuki_profiles'::regclass
  ) then
    alter table public.tsuzuki_profiles
      add constraint tsuzuki_profiles_library_visibility
      check (library_visibility in ('friends', 'nobody'));
  end if;
  if not exists (
    select 1 from pg_constraint
    where conname = 'tsuzuki_profiles_achievements'
      and conrelid = 'public.tsuzuki_profiles'::regclass
  ) then
    alter table public.tsuzuki_profiles
      add constraint tsuzuki_profiles_achievements
      check (jsonb_typeof(achievements) = 'array' and jsonb_array_length(achievements) <= 20);
  end if;
end $$;

create table if not exists public.tsuzuki_library_access (
  owner_id uuid not null references public.tsuzuki_profiles(user_id) on delete cascade,
  viewer_id uuid not null references public.tsuzuki_profiles(user_id) on delete cascade,
  allowed boolean not null default true,
  updated_at timestamptz not null default now(),
  primary key (owner_id, viewer_id)
);

alter table public.tsuzuki_library_access enable row level security;
revoke all on public.tsuzuki_library_access from public, anon, authenticated;

-- Save own visibility and shown achievements.
create or replace function public.tsuzuki_profile_settings(
  p_visibility text default null,
  p_achievements jsonb default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  me uuid := auth.uid();
  my_login text;
begin
  if me is null then raise exception 'not authenticated'; end if;
  select split_part(email, '@', 1) into my_login from auth.users where id = me;
  if my_login is null or my_login = '' then raise exception 'profile unavailable'; end if;

  insert into public.tsuzuki_profiles (user_id, login)
  values (me, my_login)
  on conflict (user_id) do update set login = excluded.login, updated_at = now();

  if p_visibility is not null then
    if p_visibility not in ('friends', 'nobody') then raise exception 'invalid visibility'; end if;
    update public.tsuzuki_profiles
      set library_visibility = p_visibility, updated_at = now()
      where user_id = me;
  end if;

  if p_achievements is not null then
    if jsonb_typeof(p_achievements) <> 'array'
       or jsonb_array_length(p_achievements) > 20
       or pg_column_size(p_achievements) > 20000 then
      raise exception 'invalid achievements';
    end if;
    update public.tsuzuki_profiles
      set achievements = p_achievements, updated_at = now()
      where user_id = me;
  end if;

  return jsonb_build_object(
    'ok', true,
    'library_visibility', (select library_visibility from public.tsuzuki_profiles where user_id = me),
    'achievements', (select achievements from public.tsuzuki_profiles where user_id = me)
  );
end;
$$;

-- Public (friend-only) profile + allowed library.
create or replace function public.tsuzuki_public_profile(p_login text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  me uuid := auth.uid();
  target uuid;
  target_login text;
  target_avatar text;
  visibility text;
  achievements jsonb;
  access_allowed boolean;
  can_view boolean := false;
  library jsonb := '[]'::jsonb;
  clean_login text;
begin
  if me is null then raise exception 'not authenticated'; end if;
  clean_login := lower(btrim(coalesce(p_login, '')));

  select pr.user_id, pr.login, pr.avatar, pr.library_visibility, pr.achievements
    into target, target_login, target_avatar, visibility, achievements
  from public.tsuzuki_profiles pr
  where lower(pr.login) = clean_login
  limit 1;

  if target is null then
    return jsonb_build_object('ok', true, 'found', false);
  end if;

  if target <> me then
    if not exists (
      select 1 from public.tsuzuki_friendships f
      where f.status = 'accepted'
        and ((f.requester = me and f.addressee = target) or (f.requester = target and f.addressee = me))
    ) then
      return jsonb_build_object('ok', false, 'error', 'not_friends');
    end if;
  end if;

  select la.allowed into access_allowed
  from public.tsuzuki_library_access la
  where la.owner_id = target and la.viewer_id = me;

  can_view := (target = me)
    or (visibility = 'friends' and coalesce(access_allowed, true))
    or (visibility = 'nobody' and access_allowed = true);

  if can_view then
    select coalesce(jsonb_agg(jsonb_build_object(
      'id', l.id,
      'title', l.title,
      'poster', l.poster,
      'status', l.status,
      'watched', l.watched
    ) order by l.id), '[]'::jsonb)
    into library
    from public.tsuzuki_library l
    where l.user_id = target;
  end if;

  return jsonb_build_object(
    'ok', true,
    'found', true,
    'login', target_login,
    'avatar', target_avatar,
    'library_visibility', visibility,
    'library_visible', can_view,
    'achievements', coalesce(achievements, '[]'::jsonb),
    'library', library
  );
end;
$$;

-- Allow or hide your library for one accepted friend.
create or replace function public.tsuzuki_friend_access(p_login text, p_allowed boolean)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  me uuid := auth.uid();
  target uuid;
  clean_login text;
begin
  if me is null then raise exception 'not authenticated'; end if;
  clean_login := lower(btrim(coalesce(p_login, '')));

  select user_id into target from public.tsuzuki_profiles where lower(login) = clean_login limit 1;
  if target is null then return jsonb_build_object('ok', false, 'error', 'user_not_found'); end if;
  if target = me then return jsonb_build_object('ok', false, 'error', 'self'); end if;

  if not exists (
    select 1 from public.tsuzuki_friendships f
    where f.status = 'accepted'
      and ((f.requester = me and f.addressee = target) or (f.requester = target and f.addressee = me))
  ) then
    return jsonb_build_object('ok', false, 'error', 'not_friends');
  end if;

  insert into public.tsuzuki_library_access (owner_id, viewer_id, allowed, updated_at)
  values (me, target, coalesce(p_allowed, true), now())
  on conflict (owner_id, viewer_id) do update
    set allowed = excluded.allowed, updated_at = now();

  return jsonb_build_object('ok', true, 'allowed', coalesce(p_allowed, true));
end;
$$;

revoke all on function public.tsuzuki_profile_settings(text, jsonb) from public, anon;
revoke all on function public.tsuzuki_public_profile(text) from public, anon;
revoke all on function public.tsuzuki_friend_access(text, boolean) from public, anon;
grant execute on function public.tsuzuki_profile_settings(text, jsonb) to authenticated;
grant execute on function public.tsuzuki_public_profile(text) to authenticated;
grant execute on function public.tsuzuki_friend_access(text, boolean) to authenticated;

commit;
