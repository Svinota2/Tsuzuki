-- Tsuzuki 2.1.0: private Watch Together rooms.
-- Public rollout remains off after installation.
begin;

do $$ begin
  if to_regclass('public.tsuzuki_profiles') is null or to_regclass('public.tsuzuki_friendships') is null
     or to_regclass('public.tsuzuki_library_access') is null then
    raise exception 'Tsuzuki account/friends migrations must already be installed';
  end if;
end $$;

create table if not exists public.tsuzuki_beta_access (
  user_id uuid primary key references auth.users(id) on delete cascade,
  enabled boolean not null default true,
  created_at timestamptz not null default now()
);
alter table public.tsuzuki_beta_access enable row level security;
revoke all on public.tsuzuki_beta_access from public, anon, authenticated;

create table if not exists public.tsuzuki_watch_rollout (
  singleton boolean primary key default true check (singleton),
  enabled_for_accounts boolean not null default false
);
insert into public.tsuzuki_watch_rollout (singleton) values (true) on conflict do nothing;
alter table public.tsuzuki_watch_rollout enable row level security;
revoke all on public.tsuzuki_watch_rollout from public, anon, authenticated;

create or replace function public.tsuzuki_watch_allowed(p_account uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from auth.users u
    where u.id = p_account and not coalesce(u.is_anonymous, false)
      and (
        exists (select 1 from public.tsuzuki_watch_rollout where enabled_for_accounts)
        or exists (select 1 from public.tsuzuki_beta_access b where b.user_id = u.id and b.enabled)
      )
  );
$$;
revoke all on function public.tsuzuki_watch_allowed(uuid) from public, anon, authenticated;

create table if not exists public.tsuzuki_watch_rooms (
  id uuid primary key default gen_random_uuid(),
  host_id uuid not null references auth.users(id) on delete cascade,
  title_id integer not null,
  episode integer not null default 1,
  season integer not null default 0,
  source_key text not null default '',
  source_kind text not null default '',
  state text not null default 'paused' check (state in ('playing','paused')),
  position_ms bigint not null default 0,
  version bigint not null default 0,
  server_at timestamptz not null default now(),
  status text not null default 'open' check (status in ('open','closed')),
  expires_at timestamptz not null default (now() + interval '6 hours'),
  created_at timestamptz not null default now(),
  closed_at timestamptz
);
create index if not exists tsuzuki_watch_rooms_open on public.tsuzuki_watch_rooms(status, expires_at);

create table if not exists public.tsuzuki_watch_members (
  room_id uuid not null references public.tsuzuki_watch_rooms(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  role text not null check (role in ('host','guest')),
  status text not null default 'active' check (status in ('active','left','kicked')),
  joined_at timestamptz not null default now(),
  disconnected_at timestamptz,
  primary key (room_id, user_id)
);

create table if not exists public.tsuzuki_watch_invites (
  id uuid primary key default gen_random_uuid(),
  room_id uuid not null references public.tsuzuki_watch_rooms(id) on delete cascade,
  inviter_id uuid not null references auth.users(id) on delete cascade,
  invitee_id uuid not null references auth.users(id) on delete cascade,
  status text not null default 'pending' check (status in ('pending','accepted','declined','revoked')),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default (now() + interval '30 minutes'),
  unique (room_id, invitee_id)
);

create table if not exists public.tsuzuki_watch_events (
  room_id uuid not null references public.tsuzuki_watch_rooms(id) on delete cascade,
  version bigint not null,
  actor_id uuid not null references auth.users(id) on delete cascade,
  state text not null check (state in ('playing','paused')),
  position_ms bigint not null check (position_ms >= 0),
  title_id integer not null,
  episode integer not null,
  season integer not null default 0,
  source_key text not null default '',
  server_at timestamptz not null default now(),
  primary key (room_id, version)
);

create table if not exists public.tsuzuki_watch_messages (
  id uuid primary key default gen_random_uuid(),
  room_id uuid not null references public.tsuzuki_watch_rooms(id) on delete cascade,
  author_id uuid not null references auth.users(id) on delete cascade,
  client_id text not null,
  body text not null check (char_length(body) between 1 and 500),
  created_at timestamptz not null default now(),
  unique (room_id, author_id, client_id)
);
create index if not exists tsuzuki_watch_messages_room on public.tsuzuki_watch_messages(room_id, created_at);

alter table public.tsuzuki_watch_rooms enable row level security;
alter table public.tsuzuki_watch_members enable row level security;
alter table public.tsuzuki_watch_invites enable row level security;
alter table public.tsuzuki_watch_events enable row level security;
alter table public.tsuzuki_watch_messages enable row level security;
revoke all on public.tsuzuki_watch_rooms, public.tsuzuki_watch_members, public.tsuzuki_watch_invites, public.tsuzuki_watch_events, public.tsuzuki_watch_messages from public, anon, authenticated;

create or replace function public.tsuzuki_watch_is_member(p_room uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1 from public.tsuzuki_watch_members m
    where m.room_id = p_room and m.user_id = auth.uid() and m.status = 'active'
  );
$$;
revoke all on function public.tsuzuki_watch_is_member(uuid) from public, anon;
grant execute on function public.tsuzuki_watch_is_member(uuid) to authenticated;

-- Read policies are only for Realtime subscriptions; writes go through RPCs.
grant select on public.tsuzuki_watch_rooms, public.tsuzuki_watch_members, public.tsuzuki_watch_events, public.tsuzuki_watch_messages to authenticated;
drop policy if exists wt_rooms_read on public.tsuzuki_watch_rooms;
create policy wt_rooms_read on public.tsuzuki_watch_rooms for select to authenticated
  using (public.tsuzuki_watch_is_member(id));
drop policy if exists wt_members_read on public.tsuzuki_watch_members;
create policy wt_members_read on public.tsuzuki_watch_members for select to authenticated
  using (user_id = auth.uid() or public.tsuzuki_watch_is_member(room_id));
drop policy if exists wt_events_read on public.tsuzuki_watch_events;
create policy wt_events_read on public.tsuzuki_watch_events for select to authenticated
  using (public.tsuzuki_watch_is_member(room_id));
drop policy if exists wt_messages_read on public.tsuzuki_watch_messages;
create policy wt_messages_read on public.tsuzuki_watch_messages for select to authenticated
  using (public.tsuzuki_watch_is_member(room_id));

create or replace function public.tsuzuki_watch_beta_enabled()
returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select public.tsuzuki_watch_allowed(auth.uid());
$$;

create or replace function public.tsuzuki_watch_create(p_title_id integer, p_episode integer, p_season integer default 0, p_source_key text default '', p_source_kind text default '')
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare me uuid := auth.uid(); rid uuid; exp timestamptz;
begin
  if me is null then raise exception 'not authenticated'; end if;
  if not public.tsuzuki_watch_allowed(me) then return jsonb_build_object('ok',false,'error','not_available'); end if;
  if p_title_id is null or p_title_id < 1 or p_episode is null or p_episode not between 1 and 10000
     or p_source_kind is distinct from 'anilibria' or p_source_key is distinct from p_title_id::text then
    return jsonb_build_object('ok',false,'error','unsupported_source');
  end if;
  perform pg_advisory_xact_lock(hashtextextended(me::text, 701));
  if exists (select 1 from public.tsuzuki_watch_rooms where host_id=me and status='open' and expires_at>now()) then
    return jsonb_build_object('ok',false,'error','room_already_open');
  end if;
  select now() + interval '6 hours' into exp;
  insert into public.tsuzuki_watch_rooms (host_id,title_id,episode,season,source_key,source_kind,expires_at)
  values (me,coalesce(p_title_id,0),greatest(1,coalesce(p_episode,1)),greatest(0,coalesce(p_season,0)),left(coalesce(p_source_key,''),220),left(coalesce(p_source_kind,''),32),exp)
  returning id into rid;
  insert into public.tsuzuki_watch_members(room_id,user_id,role) values (rid,me,'host');
  return jsonb_build_object('ok',true,'room_id',rid,'expires_at',exp);
end $$;

create or replace function public.tsuzuki_watch_invite(p_room uuid, p_login text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare me uuid := auth.uid(); target uuid; inv uuid;
begin
  if me is null then raise exception 'not authenticated'; end if;
  if not public.tsuzuki_watch_allowed(me) then return jsonb_build_object('ok',false,'error','not_available'); end if;
  perform 1 from public.tsuzuki_watch_rooms r
    where r.id = p_room and r.host_id = me and r.status = 'open' and r.expires_at > now() for update;
  if not found then raise exception 'host only'; end if;
  select user_id into target from public.tsuzuki_profiles where lower(login) = lower(btrim(coalesce(p_login,''))) limit 1;
  if target is null then return jsonb_build_object('ok',false,'error','user_not_found'); end if;
  if target = me then return jsonb_build_object('ok',false,'error','self'); end if;
  if not public.tsuzuki_watch_allowed(target) then return jsonb_build_object('ok',false,'error','not_available'); end if;
  if not exists (select 1 from public.tsuzuki_friendships f where f.status = 'accepted' and ((f.requester = me and f.addressee = target) or (f.requester = target and f.addressee = me))) then return jsonb_build_object('ok',false,'error','not_friends'); end if;
  if (select count(*) from public.tsuzuki_watch_members m where m.room_id = p_room and m.status = 'active') >= 3 then return jsonb_build_object('ok',false,'error','room_full'); end if;
  insert into public.tsuzuki_watch_invites(room_id,inviter_id,invitee_id)
  values(p_room,me,target)
  on conflict (room_id,invitee_id) do update set status='pending', created_at=now(), expires_at=now()+interval '30 minutes', inviter_id=me
  returning id into inv;
  return jsonb_build_object('ok',true,'invite_id',inv);
end $$;

create or replace function public.tsuzuki_watch_accept(p_invite uuid)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare me uuid := auth.uid(); target_room uuid; inviter uuid; r record;
begin
  if not public.tsuzuki_watch_allowed(me) then return jsonb_build_object('ok',false,'error','not_available'); end if;
  select i.room_id into target_room from public.tsuzuki_watch_invites i where i.id=p_invite and i.invitee_id=me;
  if not found then return jsonb_build_object('ok',false,'error','invite_invalid'); end if;
  select status,expires_at,host_id into r from public.tsuzuki_watch_rooms where id=target_room for update;
  if not found or r.status <> 'open' or r.expires_at <= now() then
    return jsonb_build_object('ok',false,'error','room_closed');
  end if;
  select i.inviter_id into inviter from public.tsuzuki_watch_invites i
    where i.id=p_invite and i.invitee_id=me and i.status='pending' and i.expires_at>now() for update;
  if not found then return jsonb_build_object('ok',false,'error','invite_invalid'); end if;
  if inviter <> r.host_id or not exists (
    select 1 from public.tsuzuki_friendships f where f.status='accepted'
    and ((f.requester=inviter and f.addressee=me) or (f.requester=me and f.addressee=inviter))
  ) then return jsonb_build_object('ok',false,'error','not_friends'); end if;
  if (select count(*) from public.tsuzuki_watch_members m
      where m.room_id=target_room and m.status='active' and m.user_id<>me) >= 3 then
    return jsonb_build_object('ok',false,'error','room_full');
  end if;
  insert into public.tsuzuki_watch_members(room_id,user_id,role) values(target_room,me,'guest')
    on conflict (room_id,user_id) do update set status='active', joined_at=now(), disconnected_at=null;
  update public.tsuzuki_watch_invites set status='accepted' where id=p_invite;
  return jsonb_build_object('ok',true,'room_id',target_room);
end $$;

create or replace function public.tsuzuki_watch_snapshot(p_room uuid)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare me uuid := auth.uid();
begin
  if me is null then raise exception 'not authenticated'; end if;
  if not exists (select 1 from public.tsuzuki_watch_members m where m.room_id=p_room and m.user_id=me and m.status='active') then raise exception 'not a member'; end if;
  if not exists (select 1 from public.tsuzuki_watch_rooms r where r.id=p_room and r.status='open' and r.expires_at>now()) then
    return jsonb_build_object('ok',false,'error','room_closed');
  end if;
  return jsonb_build_object(
    'ok',true,
    'room',(select to_jsonb(r) from public.tsuzuki_watch_rooms r where r.id=p_room),
    'members',(select coalesce(jsonb_agg(jsonb_build_object('login',p.login,'role',m.role,'status',m.status) order by m.role desc), '[]'::jsonb) from public.tsuzuki_watch_members m join public.tsuzuki_profiles p on p.user_id=m.user_id where m.room_id=p_room),
    'version',(select version from public.tsuzuki_watch_rooms where id=p_room)
  );
end $$;

create or replace function public.tsuzuki_watch_command(p_room uuid, p_version bigint, p_state text, p_position_ms bigint)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare me uuid := auth.uid(); next bigint; nowts timestamptz := now();
begin
  if me is null then raise exception 'not authenticated'; end if;
  if p_state not in ('playing','paused') then raise exception 'bad state'; end if;
  update public.tsuzuki_watch_rooms
    set version=version+1, state=p_state, position_ms=greatest(0,coalesce(p_position_ms,0)), server_at=nowts
    where id=p_room and host_id=me and status='open' and expires_at>now() and version=p_version
    returning version into next;
  if next is null then return jsonb_build_object('ok',false,'error','stale_or_not_host'); end if;
  insert into public.tsuzuki_watch_events(room_id,version,actor_id,state,position_ms,title_id,episode,season,source_key,server_at)
  select p_room,next,me,p_state,greatest(0,coalesce(p_position_ms,0)),title_id,episode,season,source_key,nowts from public.tsuzuki_watch_rooms where id=p_room;
  return jsonb_build_object('ok',true,'version',next,'server_at',nowts,'state',p_state,'position_ms',greatest(0,coalesce(p_position_ms,0)));
end $$;

create or replace function public.tsuzuki_watch_chat(p_room uuid, p_client_id text, p_body text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare me uuid := auth.uid(); clean text; msg uuid; recent int;
begin
  if me is null then raise exception 'not authenticated'; end if;
  if not exists (select 1 from public.tsuzuki_watch_members m where m.room_id=p_room and m.user_id=me and m.status='active') then raise exception 'not a member'; end if;
  if not exists (select 1 from public.tsuzuki_watch_rooms r where r.id=p_room and r.status='open' and r.expires_at>now()) then raise exception 'room closed'; end if;
  if length(coalesce(p_client_id,'')) not between 1 and 80 then raise exception 'bad client id'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_room::text || ':' || me::text, 702));
  select id into msg from public.tsuzuki_watch_messages
    where room_id=p_room and author_id=me and client_id=p_client_id;
  if found then return jsonb_build_object('ok',true,'id',msg); end if;
  clean := btrim(coalesce(p_body,''));
  if char_length(clean) < 1 or char_length(clean) > 500 then raise exception 'bad message'; end if;
  select count(*) into recent from public.tsuzuki_watch_messages where room_id=p_room and author_id=me and created_at > now() - interval '10 seconds';
  if recent >= 5 then raise exception 'rate limited'; end if;
  insert into public.tsuzuki_watch_messages(room_id,author_id,client_id,body)
  values(p_room,me,left(coalesce(p_client_id,''),80),clean)
  on conflict (room_id,author_id,client_id) do nothing
  returning id into msg;
  if msg is null then
    select id into msg from public.tsuzuki_watch_messages where room_id=p_room and author_id=me and client_id=p_client_id limit 1;
  end if;
  return jsonb_build_object('ok',true,'id',msg);
end $$;

create or replace function public.tsuzuki_watch_leave(p_room uuid)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare me uuid := auth.uid();
begin
  if me is null then raise exception 'not authenticated'; end if;
  update public.tsuzuki_watch_members set status='left', disconnected_at=now() where room_id=p_room and user_id=me and status='active';
  update public.tsuzuki_watch_rooms set status='closed', closed_at=now() where id=p_room and host_id=me;
  return jsonb_build_object('ok',true);
end $$;

create or replace function public.tsuzuki_watch_kick(p_room uuid, p_login text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare me uuid := auth.uid(); target uuid;
begin
  select user_id into target from public.tsuzuki_profiles where lower(login)=lower(btrim(coalesce(p_login,''))) limit 1;
  if target is null or target=me then return jsonb_build_object('ok',false); end if;
  if not exists (select 1 from public.tsuzuki_watch_rooms r where r.id=p_room and r.host_id=me and r.status='open') then return jsonb_build_object('ok',false,'error','host only'); end if;
  update public.tsuzuki_watch_members set status='kicked', disconnected_at=now() where room_id=p_room and user_id=target;
  update public.tsuzuki_watch_invites set status='revoked' where room_id=p_room and invitee_id=target;
  return jsonb_build_object('ok',true);
end $$;

revoke all on function public.tsuzuki_watch_beta_enabled() from public, anon;
revoke all on function public.tsuzuki_watch_create(integer,integer,integer,text,text) from public, anon;
revoke all on function public.tsuzuki_watch_invite(uuid,text) from public, anon;
revoke all on function public.tsuzuki_watch_accept(uuid) from public, anon;
revoke all on function public.tsuzuki_watch_snapshot(uuid) from public, anon;
revoke all on function public.tsuzuki_watch_command(uuid,bigint,text,bigint) from public, anon;
revoke all on function public.tsuzuki_watch_chat(uuid,text,text) from public, anon;
revoke all on function public.tsuzuki_watch_leave(uuid) from public, anon;
revoke all on function public.tsuzuki_watch_kick(uuid,text) from public, anon;
grant execute on function public.tsuzuki_watch_beta_enabled() to authenticated;
grant execute on function public.tsuzuki_watch_create(integer,integer,integer,text,text) to authenticated;
grant execute on function public.tsuzuki_watch_invite(uuid,text) to authenticated;
grant execute on function public.tsuzuki_watch_accept(uuid) to authenticated;
grant execute on function public.tsuzuki_watch_snapshot(uuid) to authenticated;
grant execute on function public.tsuzuki_watch_command(uuid,bigint,text,bigint) to authenticated;
grant execute on function public.tsuzuki_watch_chat(uuid,text,text) to authenticated;
grant execute on function public.tsuzuki_watch_leave(uuid) to authenticated;
grant execute on function public.tsuzuki_watch_kick(uuid,text) to authenticated;

do $$ begin
  alter publication supabase_realtime add table public.tsuzuki_watch_rooms;
exception when duplicate_object then null; end $$;
do $$ begin
  alter publication supabase_realtime add table public.tsuzuki_watch_members;
exception when duplicate_object then null; end $$;
do $$ begin
  alter publication supabase_realtime add table public.tsuzuki_watch_events;
exception when duplicate_object then null; end $$;
do $$ begin
  alter publication supabase_realtime add table public.tsuzuki_watch_messages;
exception when duplicate_object then null; end $$;

create or replace function public.tsuzuki_watch_is_member(p_room uuid)
returns boolean language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1
    from public.tsuzuki_watch_members m
    join public.tsuzuki_watch_rooms r on r.id = m.room_id and r.expires_at > now()
    where m.room_id = p_room and m.user_id = auth.uid() and m.status = 'active'
      and public.tsuzuki_watch_allowed(m.user_id)
  );
$$;

create or replace function public.tsuzuki_watch_guard_release()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare
  account uuid;
  active_count integer;
begin
  if tg_table_name = 'tsuzuki_watch_members' then
    if new.status <> 'active' then return new; end if;
  end if;
  case tg_table_name
    when 'tsuzuki_watch_invites' then account := new.invitee_id;
    when 'tsuzuki_watch_members' then account := new.user_id;
    when 'tsuzuki_watch_messages' then account := new.author_id;
    else account := new.host_id;
  end case;
  if not public.tsuzuki_watch_allowed(account) then
    raise exception 'watch together is unavailable';
  end if;
  if tg_table_name = 'tsuzuki_watch_members' then
    perform 1 from public.tsuzuki_watch_rooms r where r.id = new.room_id for update;
    select count(*) into active_count from public.tsuzuki_watch_members m
      where m.room_id = new.room_id and m.status = 'active' and m.user_id <> new.user_id;
    if active_count >= 3 then raise exception 'room full'; end if;
  end if;
  return new;
end;
$$;
revoke all on function public.tsuzuki_watch_guard_release() from public, anon, authenticated;

drop trigger if exists wt_stage_members on public.tsuzuki_watch_members;
drop trigger if exists wt_release_members on public.tsuzuki_watch_members;
create trigger wt_release_members before insert or update on public.tsuzuki_watch_members
  for each row execute function public.tsuzuki_watch_guard_release();

drop trigger if exists wt_stage_invites on public.tsuzuki_watch_invites;
drop trigger if exists wt_release_invites on public.tsuzuki_watch_invites;
create trigger wt_release_invites before insert or update on public.tsuzuki_watch_invites
  for each row execute function public.tsuzuki_watch_guard_release();

drop trigger if exists wt_stage_messages on public.tsuzuki_watch_messages;
drop trigger if exists wt_release_messages on public.tsuzuki_watch_messages;
create trigger wt_release_messages before insert on public.tsuzuki_watch_messages
  for each row execute function public.tsuzuki_watch_guard_release();

drop trigger if exists wt_stage_commands on public.tsuzuki_watch_rooms;
drop trigger if exists wt_release_commands on public.tsuzuki_watch_rooms;
create trigger wt_release_commands before update of version on public.tsuzuki_watch_rooms
  for each row execute function public.tsuzuki_watch_guard_release();

create or replace function public.tsuzuki_watch_lobby()
returns jsonb language sql stable security definer set search_path = ''
as $$
  select jsonb_build_object(
    'server_at', statement_timestamp(),
    'invites', coalesce((
      select jsonb_agg(jsonb_build_object('id', i.id, 'login', p.login) order by i.created_at desc)
      from public.tsuzuki_watch_invites i
      join public.tsuzuki_profiles p on p.user_id = i.inviter_id
      join public.tsuzuki_watch_rooms r on r.id = i.room_id
      where i.invitee_id = auth.uid() and i.status = 'pending'
        and i.expires_at > now() and r.status = 'open' and r.expires_at > now()
    ), '[]'::jsonb),
    'rooms', coalesce((
      select jsonb_agg(jsonb_build_object('id', r.id, 'login', p.login, 'role', m.role) order by r.created_at desc)
      from public.tsuzuki_watch_members m
      join public.tsuzuki_watch_rooms r on r.id = m.room_id
      left join public.tsuzuki_profiles p on p.user_id = r.host_id
      where m.user_id = auth.uid() and m.status = 'active'
        and r.status = 'open' and r.expires_at > now()
    ), '[]'::jsonb)
  )
  where public.tsuzuki_watch_beta_enabled();
$$;
revoke all on function public.tsuzuki_watch_lobby() from public, anon;
grant execute on function public.tsuzuki_watch_lobby() to authenticated;

create or replace function public.tsuzuki_watch_snapshot(p_room uuid)
returns jsonb language plpgsql stable security definer set search_path = ''
as $$
begin
  if not public.tsuzuki_watch_is_member(p_room) then raise exception 'not a member'; end if;
  if not exists (
    select 1 from public.tsuzuki_watch_rooms r
    where r.id = p_room and r.status = 'open' and r.expires_at > now()
  ) then
    return jsonb_build_object('ok', false, 'error', 'room_closed');
  end if;
  return jsonb_build_object(
    'ok', true,
    'server_at', statement_timestamp(),
    'room', (select to_jsonb(r) from public.tsuzuki_watch_rooms r where r.id = p_room),
    'version', (select r.version from public.tsuzuki_watch_rooms r where r.id = p_room),
    'members', (select coalesce(jsonb_agg(jsonb_build_object(
      'user_id', m.user_id, 'login', p.login, 'role', m.role, 'status', m.status
    ) order by m.role desc), '[]'::jsonb)
    from public.tsuzuki_watch_members m
    left join public.tsuzuki_profiles p on p.user_id = m.user_id
    where m.room_id = p_room)
  );
end;
$$;

drop policy if exists wt_messages_read on public.tsuzuki_watch_messages;
create policy wt_messages_read on public.tsuzuki_watch_messages for select to authenticated
  using (public.tsuzuki_watch_is_member(room_id) and exists (
    select 1 from public.tsuzuki_watch_rooms r where r.id = tsuzuki_watch_messages.room_id and r.status = 'open'
  ));

create or replace function public.tsuzuki_watch_shared_plans(p_login text)
returns jsonb language sql stable security definer set search_path = ''
as $$
  with peer as (
    select p.user_id from public.tsuzuki_profiles p
    where lower(p.login) = lower(btrim(p_login)) and p.user_id <> auth.uid()
  ),
  visible as (
    select pr.user_id
    from public.tsuzuki_profiles pr
    cross join peer
    left join public.tsuzuki_library_access a on
      a.owner_id = pr.user_id and a.viewer_id =
      case when pr.user_id = auth.uid() then peer.user_id else auth.uid() end
    where (pr.user_id = auth.uid() or pr.user_id = peer.user_id)
      and coalesce(a.allowed, pr.library_visibility = 'friends')
  )
  select case when public.tsuzuki_watch_beta_enabled()
      and (select count(*) from visible) = 2
      and exists (
        select 1 from public.tsuzuki_friendships f cross join peer
        where f.status = 'accepted'
          and ((f.requester = auth.uid() and f.addressee = peer.user_id)
            or (f.addressee = auth.uid() and f.requester = peer.user_id))
      )
    then jsonb_build_object('ok', true, 'titles', coalesce((
      select jsonb_agg(jsonb_build_object('id', mine.id, 'title', mine.title) order by mine.title)
      from public.tsuzuki_library mine
      join public.tsuzuki_library theirs on theirs.id = mine.id
      join peer on peer.user_id = theirs.user_id
      where mine.user_id = auth.uid() and mine.status = 'planned' and theirs.status = 'planned'
    ), '[]'::jsonb))
    else jsonb_build_object('ok', false, 'error', 'private_plans')
  end;
$$;
revoke all on function public.tsuzuki_watch_shared_plans(text) from public, anon;
grant execute on function public.tsuzuki_watch_shared_plans(text) to authenticated;

create index if not exists tsuzuki_watch_rooms_host_open
  on public.tsuzuki_watch_rooms(host_id, expires_at) where status='open';
create index if not exists tsuzuki_watch_invites_receiver_pending
  on public.tsuzuki_watch_invites(invitee_id, expires_at) where status='pending';

commit;
