alter table public.camp_athletes add column partner_id bigint references public.camp_athletes(id);

-- Coaches are explicitly assigned by an administrator, never inferred from a URL or email login.
create table private.camp_coaches(user_id uuid primary key references auth.users(id) on delete cascade);
insert into private.camp_coaches select id from auth.users where id='32fb066b-1d0f-4f81-9abc-5db846c0e65c';
create table private.camp_player_keys(
 athlete_id bigint primary key references public.camp_athletes(id) on delete cascade,
 code text unique not null default replace(gen_random_uuid()::text,'-','')
);
create table private.camp_player_access(
 user_id uuid primary key references auth.users(id) on delete cascade,
 athlete_id bigint not null references public.camp_athletes(id) on delete cascade
);
revoke all on private.camp_coaches,private.camp_player_keys,private.camp_player_access from public,anon,authenticated;
create function private.is_camp_coach() returns boolean language sql stable security definer set search_path='' as $$
 select exists(select 1 from private.camp_coaches where user_id=auth.uid());
$$;
create function private.can_read_athlete(target bigint) returns boolean language sql stable security definer set search_path='' as $$
 select private.is_camp_coach() or exists(select 1 from private.camp_player_access where user_id=auth.uid() and athlete_id=target);
$$;
revoke all on function private.is_camp_coach(),private.can_read_athlete(bigint) from public;
grant execute on function private.is_camp_coach(),private.can_read_athlete(bigint) to authenticated;
create function public.camp_is_coach() returns boolean language sql stable security definer set search_path='' as $$ select private.is_camp_coach(); $$;
revoke all on function public.camp_is_coach() from public;
grant execute on function public.camp_is_coach() to authenticated;
drop policy athlete_owner_read on public.camp_athletes;
create policy athlete_scoped_read on public.camp_athletes for select to authenticated using(private.can_read_athlete(id));

create table public.camp_training(
 athlete_id bigint primary key references public.camp_athletes(id) on delete cascade,
 state jsonb not null default '{}' check(jsonb_typeof(state)='object'),
 portrait text,
 revision integer not null default 1,
 updated_at timestamptz not null default now()
);
alter table public.camp_training enable row level security;
revoke all on public.camp_training from anon,authenticated;
grant select on public.camp_training to authenticated;
create policy training_scoped_read on public.camp_training for select to authenticated using(private.can_read_athlete(athlete_id));

create function public.camp_save_training(target bigint, data jsonb, picture text default null, expected_revision integer default 0) returns integer
language plpgsql security definer set search_path='' as $$
declare previous public.camp_training; new_revision integer;
begin
 if not private.can_read_athlete(target) then raise exception '你只能存取自己的選手資料'; end if;
 -- Serialize first writes as well as updates, so concurrent devices cannot silently overwrite.
 perform 1 from public.camp_athletes where id=target for update;
 select * into previous from public.camp_training where athlete_id=target;
 if coalesce(previous.revision,0)<>expected_revision then raise exception '資料已在其他裝置更新，請重新整理後再操作'; end if;
 if jsonb_typeof(data)<>'object' or data is null or octet_length(data::text)>200000 then raise exception '無效訓練資料'; end if;
 if picture is not null and (length(picture)>800000 or picture !~ '^data:image/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$') then raise exception '無效頭像'; end if;
 if not private.is_camp_coach() and data->>'coachReviewStatus'='approved'
    and coalesce(previous.state->>'coachReviewStatus','none')<>'approved' then raise exception '只有教練可以核准驗收'; end if;
 insert into public.camp_training(athlete_id,state,portrait,revision) values(target,data,picture,1)
 on conflict(athlete_id) do update set state=excluded.state,portrait=excluded.portrait,revision=camp_training.revision+1,updated_at=now()
 returning revision into new_revision;
 return new_revision;
end;$$;
revoke all on function public.camp_save_training(bigint,jsonb,text,integer) from public;
grant execute on function public.camp_save_training(bigint,jsonb,text,integer) to authenticated;

create function public.camp_player_code(target bigint, reset_code boolean default false) returns text
language plpgsql security definer set search_path='' as $$
declare result text;
begin
 if not private.is_camp_coach() then raise exception '只有教練可以管理選手登入碼'; end if;
 perform 1 from public.camp_athletes where id=target for update;
 if not found then raise exception '找不到選手'; end if;
 if reset_code then
   delete from private.camp_player_keys where athlete_id=target;
   delete from private.camp_player_access where athlete_id=target;
 end if;
 insert into private.camp_player_keys(athlete_id) values(target) on conflict do nothing;
 select code into result from private.camp_player_keys where athlete_id=target;
 return result;
end;$$;
create function public.camp_player_login(login_code text) returns bigint
language plpgsql security definer set search_path='' as $$
declare target bigint; linked bigint;
begin
 if auth.uid() is null then raise exception '請先建立學員登入連線'; end if;
 if private.is_camp_coach() then raise exception '請先登出教練，再使用選手入口'; end if;
 select athlete_id into target from private.camp_player_keys where code=trim(login_code) for share;
 if target is null then raise exception '選手登入碼不正確或已重設'; end if;
 insert into private.camp_player_access(user_id,athlete_id) values(auth.uid(),target) on conflict(user_id) do nothing;
 select athlete_id into linked from private.camp_player_access where user_id=auth.uid();
 if linked<>target then raise exception '目前已登入另一位選手，請先登出'; end if;
 return target;
end;$$;
revoke all on function public.camp_player_code(bigint,boolean),public.camp_player_login(text) from public;
grant execute on function public.camp_player_code(bigint,boolean),public.camp_player_login(text) to authenticated;

-- The unfinished roster RPC also requires the explicit coach role.
create or replace function public.camp_add_athlete(payload jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  actor uuid := auth.uid();
  athlete public.camp_athletes;
begin
  if not private.is_camp_coach() then
    raise exception '請先登入教練 Email，再新增選手';
  end if;
  insert into public.camp_athletes (
    owner_id, request_id, name, unit, grade, division, fist, weapon, default_track
  ) values (
    actor, (payload->>'request_id')::uuid, trim(payload->>'name'),
    coalesce(nullif(trim(payload->>'unit'),''),'未填'),
    payload->>'grade',
    coalesce(nullif(trim(payload->>'division'),''),left(payload->>'grade',1)||'綜合'),
    coalesce(nullif(trim(payload->>'fist'),''),'無'),
    coalesce(nullif(trim(payload->>'weapon'),''),'無'),
    coalesce(payload->>'default_track','home')
  )
  on conflict (owner_id,request_id) do update set request_id=excluded.request_id
  returning * into athlete;
  return to_jsonb(athlete) - 'owner_id' - 'request_id';
end;
$$;
revoke all on function public.camp_add_athlete(jsonb) from public;
grant execute on function public.camp_add_athlete(jsonb) to authenticated;
create table public.camp_announcements(
 id bigint generated always as identity primary key,
 title text not null check(length(trim(title)) between 1 and 120),
 body text not null check(length(trim(body)) between 1 and 5000),
 created_by uuid not null references auth.users(id),
 created_at timestamptz not null default now()
);
alter table public.camp_announcements enable row level security;
revoke all on public.camp_announcements from anon,authenticated;
grant select on public.camp_announcements to authenticated;
create policy announcement_read on public.camp_announcements for select to authenticated using(
 private.is_camp_coach() or exists(select 1 from public.camp_athletes where private.can_read_athlete(id))
);
create function public.camp_publish_announcement(headline text, content text) returns bigint
language plpgsql security definer set search_path='' as $$
declare result bigint;
begin
 if not private.is_camp_coach() then raise exception '只有教練可以發布公告'; end if;
 insert into public.camp_announcements(title,body,created_by) values(trim(headline),trim(content),auth.uid()) returning id into result;
 return result;
end;$$;
create function public.camp_delete_announcement(target bigint) returns void
language plpgsql security definer set search_path='' as $$
begin
 if not private.is_camp_coach() then raise exception '只有教練可以刪除公告'; end if;
 delete from public.camp_announcements where id=target;
end;$$;
revoke all on function public.camp_publish_announcement(text,text),public.camp_delete_announcement(bigint) from public;
grant execute on function public.camp_publish_announcement(text,text),public.camp_delete_announcement(bigint) to authenticated;

-- Move the original 21 profiles out of the public HTML.
insert into public.camp_athletes(id,owner_id,request_id,name,unit,grade,division,fist,weapon,default_track) overriding system value select 1,'32fb066b-1d0f-4f81-9abc-5db846c0e65c','00000000-0000-4000-8000-000000000001','趙冠穎','永工','高三','高男','38拳','32刀','saturday' where exists(select 1 from auth.users where id='32fb066b-1d0f-4f81-9abc-5db846c0e65c') on conflict(id) do nothing;
insert into public.camp_athletes(id,owner_id,request_id,name,unit,grade,division,fist,weapon,default_track) overriding system value select 2,'32fb066b-1d0f-4f81-9abc-5db846c0e65c','00000000-0000-4000-8000-000000000002','陳彥廷','秀工','高二','高男','99拳','56扇','saturday' where exists(select 1 from auth.users where id='32fb066b-1d0f-4f81-9abc-5db846c0e65c') on conflict(id) do nothing;
insert into public.camp_athletes(id,owner_id,request_id,name,unit,grade,division,fist,weapon,default_track) overriding system value select 3,'32fb066b-1d0f-4f81-9abc-5db846c0e65c','00000000-0000-4000-8000-000000000003','鄭羽彤','北中','國三','國女','易簡','32刀','both' where exists(select 1 from auth.users where id='32fb066b-1d0f-4f81-9abc-5db846c0e65c') on conflict(id) do nothing;
insert into public.camp_athletes(id,owner_id,request_id,name,unit,grade,division,fist,weapon,default_track) overriding system value select 4,'32fb066b-1d0f-4f81-9abc-5db846c0e65c','00000000-0000-4000-8000-000000000004','謝彤澤','北中','國二','國男','64拳','32刀','both' where exists(select 1 from auth.users where id='32fb066b-1d0f-4f81-9abc-5db846c0e65c') on conflict(id) do nothing;
insert into public.camp_athletes(id,owner_id,request_id,name,unit,grade,division,fist,weapon,default_track) overriding system value select 5,'32fb066b-1d0f-4f81-9abc-5db846c0e65c','00000000-0000-4000-8000-000000000005','謝昀庭','螺陽','小六','小女','易簡','54劍','both' where exists(select 1 from auth.users where id='32fb066b-1d0f-4f81-9abc-5db846c0e65c') on conflict(id) do nothing;
insert into public.camp_athletes(id,owner_id,request_id,name,unit,grade,division,fist,weapon,default_track) overriding system value select 6,'32fb066b-1d0f-4f81-9abc-5db846c0e65c','00000000-0000-4000-8000-000000000006','柯依媃','華德福','國一','國女','易簡','32刀','thursday' where exists(select 1 from auth.users where id='32fb066b-1d0f-4f81-9abc-5db846c0e65c') on conflict(id) do nothing;
insert into public.camp_athletes(id,owner_id,request_id,name,unit,grade,division,fist,weapon,default_track) overriding system value select 7,'32fb066b-1d0f-4f81-9abc-5db846c0e65c','00000000-0000-4000-8000-000000000007','鄭安廷','忠孝','小五','小男','38拳','54劍','thursday' where exists(select 1 from auth.users where id='32fb066b-1d0f-4f81-9abc-5db846c0e65c') on conflict(id) do nothing;
insert into public.camp_athletes(id,owner_id,request_id,name,unit,grade,division,fist,weapon,default_track) overriding system value select 8,'32fb066b-1d0f-4f81-9abc-5db846c0e65c','00000000-0000-4000-8000-000000000008','黃靖芸','信義','小五','小女','易簡','54劍','thursday' where exists(select 1 from auth.users where id='32fb066b-1d0f-4f81-9abc-5db846c0e65c') on conflict(id) do nothing;
insert into public.camp_athletes(id,owner_id,request_id,name,unit,grade,division,fist,weapon,default_track) overriding system value select 9,'32fb066b-1d0f-4f81-9abc-5db846c0e65c','00000000-0000-4000-8000-000000000009','陳暄棣','南興','小四','小男','38拳','56扇','thursday' where exists(select 1 from auth.users where id='32fb066b-1d0f-4f81-9abc-5db846c0e65c') on conflict(id) do nothing;
insert into public.camp_athletes(id,owner_id,request_id,name,unit,grade,division,fist,weapon,default_track) overriding system value select 10,'32fb066b-1d0f-4f81-9abc-5db846c0e65c','00000000-0000-4000-8000-000000000010','蘇宥睿','台中','小二','小男','38拳','54劍','thursday' where exists(select 1 from auth.users where id='32fb066b-1d0f-4f81-9abc-5db846c0e65c') on conflict(id) do nothing;
insert into public.camp_athletes(id,owner_id,request_id,name,unit,grade,division,fist,weapon,default_track) overriding system value select 11,'32fb066b-1d0f-4f81-9abc-5db846c0e65c','00000000-0000-4000-8000-000000000011','柯鈞栩','華德福','小一','小男','38拳','56扇','thursday' where exists(select 1 from auth.users where id='32fb066b-1d0f-4f81-9abc-5db846c0e65c') on conflict(id) do nothing;
insert into public.camp_athletes(id,owner_id,request_id,name,unit,grade,division,fist,weapon,default_track) overriding system value select 12,'32fb066b-1d0f-4f81-9abc-5db846c0e65c','00000000-0000-4000-8000-000000000012','柯善行','彰泰','國二','國男','38拳','32刀','school' where exists(select 1 from auth.users where id='32fb066b-1d0f-4f81-9abc-5db846c0e65c') on conflict(id) do nothing;
insert into public.camp_athletes(id,owner_id,request_id,name,unit,grade,division,fist,weapon,default_track) overriding system value select 13,'32fb066b-1d0f-4f81-9abc-5db846c0e65c','00000000-0000-4000-8000-000000000013','莊采菲','彰泰','國三','國女','64拳','推手(搭檔:黃歆茹)','school' where exists(select 1 from auth.users where id='32fb066b-1d0f-4f81-9abc-5db846c0e65c') on conflict(id) do nothing;
insert into public.camp_athletes(id,owner_id,request_id,name,unit,grade,division,fist,weapon,default_track) overriding system value select 14,'32fb066b-1d0f-4f81-9abc-5db846c0e65c','00000000-0000-4000-8000-000000000014','李羽彤','彰泰','國二','國女','64拳','推手(搭檔:柯媄欣)','school' where exists(select 1 from auth.users where id='32fb066b-1d0f-4f81-9abc-5db846c0e65c') on conflict(id) do nothing;
insert into public.camp_athletes(id,owner_id,request_id,name,unit,grade,division,fist,weapon,default_track) overriding system value select 15,'32fb066b-1d0f-4f81-9abc-5db846c0e65c','00000000-0000-4000-8000-000000000015','黃歆茹','彰泰','國一','國女','64拳','推手(搭檔:莊采菲)','school' where exists(select 1 from auth.users where id='32fb066b-1d0f-4f81-9abc-5db846c0e65c') on conflict(id) do nothing;
insert into public.camp_athletes(id,owner_id,request_id,name,unit,grade,division,fist,weapon,default_track) overriding system value select 16,'32fb066b-1d0f-4f81-9abc-5db846c0e65c','00000000-0000-4000-8000-000000000016','柯媄欣','彰泰','國一','國女','64拳','推手(搭檔:李羽彤)','school' where exists(select 1 from auth.users where id='32fb066b-1d0f-4f81-9abc-5db846c0e65c') on conflict(id) do nothing;
insert into public.camp_athletes(id,owner_id,request_id,name,unit,grade,division,fist,weapon,default_track) overriding system value select 17,'32fb066b-1d0f-4f81-9abc-5db846c0e65c','00000000-0000-4000-8000-000000000017','陳暄耘','彰興','國二','國男','64拳','32刀','saturday' where exists(select 1 from auth.users where id='32fb066b-1d0f-4f81-9abc-5db846c0e65c') on conflict(id) do nothing;
insert into public.camp_athletes(id,owner_id,request_id,name,unit,grade,division,fist,weapon,default_track) overriding system value select 18,'32fb066b-1d0f-4f81-9abc-5db846c0e65c','00000000-0000-4000-8000-000000000018','曾郁芹','同富','小六','小女','64拳','54劍','thursday' where exists(select 1 from auth.users where id='32fb066b-1d0f-4f81-9abc-5db846c0e65c') on conflict(id) do nothing;
insert into public.camp_athletes(id,owner_id,request_id,name,unit,grade,division,fist,weapon,default_track) overriding system value select 19,'32fb066b-1d0f-4f81-9abc-5db846c0e65c','00000000-0000-4000-8000-000000000019','曾柚青','同富','小四','小女','64拳','54劍','thursday' where exists(select 1 from auth.users where id='32fb066b-1d0f-4f81-9abc-5db846c0e65c') on conflict(id) do nothing;
insert into public.camp_athletes(id,owner_id,request_id,name,unit,grade,division,fist,weapon,default_track) overriding system value select 20,'32fb066b-1d0f-4f81-9abc-5db846c0e65c','00000000-0000-4000-8000-000000000020','曾禹智','同富','小二','小男','無','56扇','thursday' where exists(select 1 from auth.users where id='32fb066b-1d0f-4f81-9abc-5db846c0e65c') on conflict(id) do nothing;
insert into public.camp_athletes(id,owner_id,request_id,name,unit,grade,division,fist,weapon,default_track) overriding system value select 21,'32fb066b-1d0f-4f81-9abc-5db846c0e65c','00000000-0000-4000-8000-000000000021','陳玟綺','台中','國二','國女','易簡','54劍','saturday' where exists(select 1 from auth.users where id='32fb066b-1d0f-4f81-9abc-5db846c0e65c') on conflict(id) do nothing;

update public.camp_athletes set partner_id=case id when 13 then 15 when 14 then 16 when 15 then 13 when 16 then 14 end where id in (13,14,15,16);
