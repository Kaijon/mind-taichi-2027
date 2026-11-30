-- Private room channel joins require the same authenticated membership as snapshots.
create policy camp_room_channel_read
on realtime.messages for select to authenticated
using (
  exists (
    select 1 from public.camp_rooms r
    where 'camp:' || r.id::text = (select realtime.topic())
      and private.can_read_room(r.id)
  )
);
