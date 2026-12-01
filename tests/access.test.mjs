import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';

test('coach role, player isolation, scoped login, cloud revisions and bulletin permissions', async t => {
  const db = new PGlite(); t.after(() => db.close());
  const coach = '32fb066b-1d0f-4f81-9abc-5db846c0e65c';
  const player = '00000000-0000-4000-8000-000000000002';
  const other = '00000000-0000-4000-8000-000000000003';
  const stranger = '00000000-0000-4000-8000-000000000004';
  await db.exec(`create role anon; create role authenticated; create schema auth;
    create table auth.users(id uuid primary key);
    create function auth.uid() returns uuid language sql as $$ select nullif(current_setting('test.uid',true),'')::uuid $$;
    create function auth.jwt() returns jsonb language sql as $$ select '{}'::jsonb $$;
    grant usage on schema auth to authenticated;
    grant execute on all functions in schema auth to authenticated;`);
  for (const id of [coach,player,other,stranger]) await db.query('insert into auth.users values($1)', [id]);
  for (const file of ['202611270001_multiplayer.sql','202611300001_athlete_roster.sql','202612010001_player_access.sql','202612010002_training_validation.sql']) {
    await db.exec((await readFile('supabase/migrations/' + file,'utf8')).replace('alter publication supabase_realtime add table public.camp_rooms;',''));
  }
  async function as(id) {
    await db.exec('reset role');
    await db.query("select set_config('test.uid',$1,false)",[id || '']);
    await db.exec('set role ' + (id ? 'authenticated' : 'anon'));
  }
  async function scalar(sql,args=[]) { return (await db.query(sql,args)).rows[0]?.value; }
  await as(stranger);
  assert.equal(await scalar('select camp_is_coach() as value'),false);
  assert.equal((await db.query('select * from camp_athletes')).rows.length,0);
  await assert.rejects(db.query('select * from private.camp_player_keys'),/permission denied/);
  await assert.rejects(db.query("select camp_add_athlete('{}')"),/教練/);
  await as(coach);
  assert.equal((await db.query('select * from camp_athletes')).rows.length,21);
  const code = await scalar('select camp_player_code(1) as value');
  const secondCode = await scalar('select camp_player_code(2) as value');
  assert.equal(await scalar('select camp_player_code(1) as value'),code);
  await scalar("select camp_publish_announcement('週六集訓','請帶水壺') as value");
  await as(player);
  await assert.rejects(db.query("select camp_player_login('wrong')"),/不正確/);
  assert.equal(await scalar('select camp_player_login($1) as value',[code]),1);
  assert.deepEqual((await db.query('select id from camp_athletes')).rows.map(r=>r.id),[1]);
  assert.equal((await db.query('select * from camp_announcements')).rows.length,1);
  await assert.rejects(db.query("select camp_publish_announcement('假公告','偽造')"),/教練/);
  await assert.rejects(db.query('select camp_player_code(2)'),/教練/);
  await assert.rejects(db.query('select camp_player_login($1)',[secondCode]),/另一位/);
  await assert.rejects(db.query(`select camp_save_training(2,'{}')`),/自己/);
  await assert.rejects(db.query(`select camp_save_training(1,'{"qiPoints":"<img>"}')`),/training_state_shape/);
  await assert.rejects(db.query(`select camp_save_training(1,'{"coachReviewStatus":"approved"}')`),/教練/);
  assert.equal(await scalar(`select camp_save_training(1,'{"qiPoints":20}',null,0) as value`),1);
  await assert.rejects(db.query(`select camp_save_training(1,'{}',null,0)`),/其他裝置/);
  await assert.rejects(db.query('update camp_athletes set name=$1 where id=2',['假名']),/permission denied/);
  await as(other); await scalar('select camp_player_login($1) as value',[secondCode]);
  assert.equal((await db.query('select * from camp_training')).rows.length,0);
  await as(stranger);
  assert.equal((await db.query('select * from camp_announcements')).rows.length,0);
  await as(coach);
  assert.equal((await db.query('select * from camp_training')).rows[0].state.qiPoints,20);
  await scalar(`select camp_save_training(1,'{"qiPoints":22,"coachReviewStatus":"approved"}',null,1) as value`);
  const reset = await scalar('select camp_player_code(1,true) as value');
  assert.notEqual(reset,code);
  await as(player);
  assert.equal((await db.query('select * from camp_athletes')).rows.length,0);
  assert.equal((await db.query('select * from camp_training')).rows.length,0);
  await assert.rejects(db.query('select camp_player_login($1)',[code]),/不正確/);
  await scalar('select camp_player_login($1) as value',[reset]);
  await as(null);
  await assert.rejects(db.query('select * from camp_athletes'),/permission denied/);
  await assert.rejects(db.query('select camp_player_login($1)',[reset]),/permission denied/);
});
