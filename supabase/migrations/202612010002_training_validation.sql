-- Training data is rendered in the coach dashboard; reject malformed collection/numeric fields.
create function private.valid_training_state(data jsonb) returns boolean
language plpgsql immutable set search_path='' as $$
declare key text; item jsonb;
begin
 if jsonb_typeof(data)<>'object' then return false; end if;
 foreach key in array array['qiPoints','harmonyEnergy','mirrorPoints','drawTickets','flowLevel'] loop
   if data ? key then
     if jsonb_typeof(data->key)<>'number' then return false; end if;
     if (data->>key)::numeric not between 0 and 1000000000 then return false; end if;
   end if;
 end loop;
 foreach key in array array['unlockedCardIds','weeklyStamps','weeklyDoubleBonus','weeklyReview48h','logs'] loop
   if data ? key and jsonb_typeof(data->key)<>'array' then return false; end if;
 end loop;
 if data ? 'daily' then
   if jsonb_typeof(data->'daily')<>'object' then return false; end if;
   foreach key in array array['routineCount','basicCount'] loop
     if data->'daily' ? key and jsonb_typeof(data->'daily'->key)<>'number' then return false; end if;
   end loop;
 end if;
 if data ? 'completedTasks' and jsonb_typeof(data->'completedTasks')<>'object' then return false; end if;
 for item in select value from jsonb_array_elements(coalesce(data->'logs','[]')) loop
   if jsonb_typeof(item)<>'object' then return false; end if;
 end loop;
 return true;
end;$$;
revoke all on function private.valid_training_state(jsonb) from public;
alter table public.camp_training add constraint training_state_shape check(private.valid_training_state(state));
