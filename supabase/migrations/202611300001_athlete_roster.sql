create table public.camp_athletes (
  id bigint generated always as identity (start with 22) primary key,
  owner_id uuid not null references auth.users(id) on delete cascade,
  request_id uuid not null,
  name text not null check (length(trim(name)) between 1 and 50),
  unit text not null default '未填' check (length(unit) between 1 and 80),
  grade text not null check (grade in ('小一','小二','小三','小四','小五','小六','國一','國二','國三','高一','高二','高三')),
  division text not null check (length(division) between 1 and 20),
  fist text not null default '無' check (length(fist) between 1 and 80),
  weapon text not null default '無' check (length(weapon) between 1 and 80),
  default_track text not null default 'home' check (default_track in ('school','thursday','saturday','both','home')),
  created_at timestamptz not null default now(),
  unique (owner_id, request_id)
);
alter table public.camp_athletes enable row level security;
revoke all on public.camp_athletes from anon, authenticated;
grant select on public.camp_athletes to authenticated;
create policy athlete_owner_read on public.camp_athletes for select to authenticated
using (owner_id = (select auth.uid()));

create function public.camp_add_athlete(payload jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  actor uuid := auth.uid();
  athlete public.camp_athletes;
begin
  if actor is null or coalesce((auth.jwt()->>'is_anonymous')::boolean, false) then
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
