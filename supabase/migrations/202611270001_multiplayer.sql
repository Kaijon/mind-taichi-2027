create schema if not exists private;
revoke all on schema private from public;

create table public.camp_rooms (
 id uuid primary key default gen_random_uuid(),
 code text unique not null default upper(substr(replace(gen_random_uuid()::text,'-',''),1,8)),
 owner_id uuid not null references auth.users(id),
 title text not null check(length(title) between 1 and 80),
 status text not null default 'lobby' check(status in ('lobby','active','paused','ended')),
 version integer not null default 0,
 created_at timestamptz not null default now()
);
create table public.camp_teams (
 id uuid primary key default gen_random_uuid(),
 room_id uuid not null references public.camp_rooms(id) on delete cascade,
 name text not null,
 unique(id, room_id),
 unique(room_id, name)
);
create table public.camp_members (
 id uuid primary key default gen_random_uuid(),
 room_id uuid not null references public.camp_rooms(id) on delete cascade,
 user_id uuid not null references auth.users(id),
 nickname text not null check(length(nickname) between 1 and 24),
 team_id uuid,
 present boolean not null default true,
 unique(room_id,user_id),
 unique(id,room_id),
 foreign key(team_id,room_id) references public.camp_teams(id,room_id)
);
create table public.camp_rounds (
 id uuid primary key default gen_random_uuid(),
 room_id uuid not null unique references public.camp_rooms(id) on delete cascade,
 task text not null check(length(task) between 1 and 1000),
 created_at timestamptz not null default now(),
 unique(id,room_id)
);
create table public.camp_roster (
 round_id uuid not null,
 room_id uuid not null,
 member_id uuid not null,
 team_id uuid not null,
 primary key(round_id,member_id),
 foreign key(round_id,room_id) references public.camp_rounds(id,room_id),
 foreign key(member_id,room_id) references public.camp_members(id,room_id),
 foreign key(team_id,room_id) references public.camp_teams(id,room_id)
);
create table public.camp_submissions (
 round_id uuid not null,
 member_id uuid not null,
 status text not null default 'pending' check(status in ('pending','returned','approved')),
 note text not null check(length(note) between 1 and 500),
 feedback text not null default '' check(length(feedback)<=500),
 submitted_at timestamptz not null default now(),
 reviewed_at timestamptz,
 primary key(round_id,member_id),
 foreign key(round_id,member_id) references public.camp_roster(round_id,member_id)
);
create table public.camp_rewards (
 round_id uuid not null,
 member_id uuid not null,
 awarded_at timestamptz not null default now(),
 primary key(round_id,member_id),
 foreign key(round_id,member_id) references public.camp_roster(round_id,member_id)
);

create function private.can_read_room(target uuid) returns boolean
language sql stable security definer set search_path='' as $$
 select exists(select 1 from public.camp_rooms where id=target and owner_id=auth.uid())
 or exists(select 1 from public.camp_members where room_id=target and user_id=auth.uid());
$$;
revoke all on function private.can_read_room(uuid) from public;
grant usage on schema private to authenticated;
grant execute on function private.can_read_room(uuid) to authenticated;

alter table public.camp_rooms enable row level security;
alter table public.camp_teams enable row level security;
alter table public.camp_members enable row level security;
alter table public.camp_rounds enable row level security;
alter table public.camp_roster enable row level security;
alter table public.camp_submissions enable row level security;
alter table public.camp_rewards enable row level security;
revoke all on public.camp_rooms,public.camp_teams,public.camp_members,public.camp_rounds,public.camp_roster,public.camp_submissions,public.camp_rewards from anon,authenticated;
grant select on public.camp_rooms to authenticated;
create policy room_read on public.camp_rooms for select to authenticated using(private.can_read_room(id));

-- All mutation requests lock the room first, serializing concurrent approvals.
-- No client has direct table write privileges.
create function public.camp_command(action text, payload jsonb default '{}') returns uuid
language plpgsql security definer set search_path='' as $$
#variable_conflict use_variable
declare
 actor uuid := auth.uid();
 room public.camp_rooms;
 member public.camp_members;
 round_id uuid;
 target_member uuid;
 target_team uuid;
 room_id uuid;
begin
 if actor is null then raise exception '請先登入'; end if;
 if action='create' then
   -- Anonymous child sessions cannot create coach rooms.
   if coalesce((auth.jwt()->>'is_anonymous')::boolean,false) then
     raise exception '教練請先使用電子郵件登入';
   end if;
   insert into public.camp_rooms(owner_id,title)
   values(actor,trim(payload->>'title')) returning id into room_id;
   insert into public.camp_teams(room_id,name) values(room_id,'青竹隊'),(room_id,'白鶴隊'),(room_id,'流水隊');
   return room_id;
 end if;
 if action='join' then
   select * into room from public.camp_rooms where code=upper(trim(payload->>'code')) for update;
 else
   select * into room from public.camp_rooms where id=(payload->>'room_id')::uuid for update;
 end if;
 if room.id is null then raise exception '找不到房間'; end if;
 if action='join' then
   if room.status<>'lobby' then raise exception '此房間已開始，請使用原登入裝置恢復遊戲'; end if;
   if room.owner_id=actor then return room.id; end if;
   if (select count(*) from public.camp_members where camp_members.room_id=room.id)>=60
      and not exists(select 1 from public.camp_members where camp_members.room_id=room.id and user_id=actor)
      then raise exception '房間已滿'; end if;
   insert into public.camp_members(room_id,user_id,nickname)
   values(room.id,actor,trim(payload->>'nickname'))
   on conflict on constraint camp_members_room_id_user_id_key do update set nickname=excluded.nickname;
 else
   select * into member from public.camp_members where camp_members.room_id=room.id and user_id=actor;
   if action='submit' then
     if room.status<>'active' then raise exception '請等待教練開始或繼續'; end if;
     select id into round_id from public.camp_rounds where camp_rounds.room_id=room.id;
     if not exists(select 1 from public.camp_roster where camp_roster.round_id=round_id and member_id=member.id) then
       raise exception '你不在本回合出席名單';
     end if;
     insert into public.camp_submissions(round_id,member_id,note)
     values(round_id,member.id,trim(payload->>'note'))
     on conflict on constraint camp_submissions_pkey do update set
       note=excluded.note,status='pending',submitted_at=now(),feedback='',reviewed_at=null
       where camp_submissions.status='returned';
   else
     if room.owner_id<>actor then raise exception '只有本房教練可以操作'; end if;
     case action
     when 'assign' then
       if room.status<>'lobby' then raise exception '開關後名單已鎖定'; end if;
       update public.camp_members set team_id=(payload->>'team_id')::uuid,
          present=coalesce((payload->>'present')::boolean,true)
       where id=(payload->>'member_id')::uuid and camp_members.room_id=room.id;
       if not found then raise exception '找不到隊員'; end if;
     when 'start' then
       if room.status<>'lobby' then raise exception '此回合已開始'; end if;
       if not exists(select 1 from public.camp_members where camp_members.room_id=room.id and present) then
         raise exception '請先確認至少一位出席隊員';
       end if;
       if exists(select 1 from public.camp_members where camp_members.room_id=room.id and present and team_id is null) then
         raise exception '請先替出席隊員分隊';
       end if;
       insert into public.camp_rounds(room_id,task) values(room.id,trim(payload->>'task')) returning id into round_id;
       insert into public.camp_roster(round_id,room_id,member_id,team_id)
       select round_id,room.id,id,team_id from public.camp_members where camp_members.room_id=room.id and present;
       update public.camp_rooms set status='active' where id=room.id;
     when 'pause' then
       if room.status<>'active' then raise exception '房間尚未開始'; end if;
       update public.camp_rooms set status='paused' where id=room.id;
     when 'resume' then
       if room.status<>'paused' then raise exception '房間未暫停'; end if;
       update public.camp_rooms set status='active' where id=room.id;
     when 'end' then
       update public.camp_rooms set status='ended' where id=room.id;
     when 'review' then
       if room.status<>'active' then raise exception '請先繼續遊戲再驗收'; end if;
       select id into round_id from public.camp_rounds where camp_rounds.room_id=room.id;
       target_member := (payload->>'member_id')::uuid;
       if payload->>'status' not in ('approved','returned') or payload->>'status' is null then
         raise exception '無效驗收結果';
       end if;
       update public.camp_submissions set status=payload->>'status',
          feedback=coalesce(trim(payload->>'feedback'),''),reviewed_at=now()
       where camp_submissions.round_id=round_id and member_id=target_member and status='pending';
       if found and payload->>'status'='approved' then
         insert into public.camp_rewards(round_id,member_id) values(round_id,target_member)
         on conflict do nothing;
       end if;
     else raise exception '無效操作';
     end case;
   end if;
 end if;
 update public.camp_rooms set version=version+1 where id=room.id;
 return room.id;
end;
$$;
revoke all on function public.camp_command(text,jsonb) from public;
grant execute on function public.camp_command(text,jsonb) to authenticated;

create function public.camp_snapshot(target uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare result jsonb;
begin
 if not private.can_read_room(target) then raise exception '無法讀取此房間'; end if;
 select jsonb_build_object(
 'room',to_jsonb(r)-'owner_id',
 'is_coach',r.owner_id=auth.uid(),
 'teams',(select coalesce(jsonb_agg(to_jsonb(t)),'[]') from public.camp_teams t where t.room_id=r.id),
 'members',(select coalesce(jsonb_agg(jsonb_build_object(
   'id',m.id,'nickname',m.nickname,'team_id',m.team_id,'present',m.present,'is_me',m.user_id=auth.uid()
 )),'[]') from public.camp_members m where m.room_id=r.id),
 'round',(select to_jsonb(g) from public.camp_rounds g where g.room_id=r.id),
 'roster',(select coalesce(jsonb_agg(to_jsonb(x)),'[]') from public.camp_roster x where x.room_id=r.id),
 'submissions',(select coalesce(jsonb_agg(to_jsonb(s)),'[]') from public.camp_submissions s
   join public.camp_rounds g on g.id=s.round_id join public.camp_members m on m.id=s.member_id
   where g.room_id=r.id and (r.owner_id=auth.uid() or m.user_id=auth.uid())),
 'rewards',(select coalesce(jsonb_agg(jsonb_build_object('member_id',w.member_id)),'[]') from public.camp_rewards w
   join public.camp_rounds g on g.id=w.round_id where g.room_id=r.id)
 ) into result from public.camp_rooms r where r.id=target;
 return result;
end;
$$;
revoke all on function public.camp_snapshot(uuid) from public;
grant execute on function public.camp_snapshot(uuid) to authenticated;

alter publication supabase_realtime add table public.camp_rooms;
