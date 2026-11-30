import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";

test("database enforces identity, room isolation, locked roster and one award per player", async (t) => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`
 create role anon;
 create role authenticated;
 create schema auth;
 create table auth.users(id uuid primary key);
 create function auth.uid() returns uuid language sql as $$ select nullif(current_setting('test.uid',true),'')::uuid $$;
 create function auth.jwt() returns jsonb language sql as $$ select jsonb_build_object('is_anonymous',current_setting('test.anonymous',true)='true') $$;
 grant usage on schema auth to authenticated;
 grant execute on all functions in schema auth to authenticated;
 `);
  const migration = await readFile(
    "supabase/migrations/202611270001_multiplayer.sql",
    "utf8",
  );
  await db.exec(
    migration.replace(
      "alter publication supabase_realtime add table public.camp_rooms;",
      "",
    ),
  );
  const ids = Array.from(
    { length: 24 },
    (_, i) => "00000000-0000-4000-8000-" + String(i + 1).padStart(12, "0"),
  );
  for (const id of ids)
    await db.query("insert into auth.users values ($1)", [id]);
  async function asUser(id, anonymous = false) {
    await db.exec("reset role");
    await db.query(
      "select set_config('test.uid',$1,false), set_config('test.anonymous',$2,false)",
      [id, String(anonymous)],
    );
    await db.exec("set role authenticated");
  }
  async function command(action, payload = {}) {
    return (
      await db.query("select public.camp_command($1,$2::jsonb) as id", [
        action,
        JSON.stringify(payload),
      ])
    ).rows[0].id;
  }
  async function snapshot(id) {
    return (await db.query("select public.camp_snapshot($1) as data", [id]))
      .rows[0].data;
  }
  await asUser(ids[0]);
  const room = await command("create", { title: "21 人集訓" });
  let state = await snapshot(room);
  const code = state.room.code;
  const teams = state.teams;
  for (let i = 1; i <= 21; i++) {
    await asUser(ids[i], true);
    await command("join", { code, nickname: "隊員" + i });
  }
  await asUser(ids[22], true);
  await assert.rejects(command("create", { title: "冒充教練" }), /教練/);
  await assert.rejects(snapshot(room), /無法讀取/);
  await asUser(ids[0]);
  state = await snapshot(room);
  assert.equal(state.members.length, 21);
  for (let i = 0; i < state.members.length; i++) {
    await command("assign", {
      room_id: room,
      member_id: state.members[i].id,
      team_id: teams[i % 3].id,
      present: true,
    });
  }
  await command("start", { room_id: room, task: "教練指定動作與個人發現" });
  await assert.rejects(
    command("assign", {
      room_id: room,
      member_id: state.members[0].id,
      team_id: teams[0].id,
    }),
    /鎖定/,
  );
  for (let i = 1; i <= 21; i++) {
    await asUser(ids[i], true);
    await assert.rejects(command("pause", { room_id: room }), /只有本房教練/);
    await command("submit", { room_id: room, note: "今天更穩了" });
    await command("submit", { room_id: room, note: "重複點擊" });
    const own = await snapshot(room);
    assert.equal(own.submissions.length, 1);
    assert.equal(own.submissions[0].note, "今天更穩了");
    await assert.rejects(
      db.query("update public.camp_rooms set status='ended' where id=$1", [
        room,
      ]),
      /permission denied/,
    );
  }
  await asUser(ids[0]);
  state = await snapshot(room);
  const first = state.members[0].id;
  await command("review", {
    room_id: room,
    member_id: first,
    status: "returned",
    feedback: "請再觀察眼神",
  });
  const firstUser = ids[state.members.findIndex((m) => m.id === first) + 1];
  await asUser(firstUser, true);
  await command("submit", { room_id: room, note: "重新練習" });
  await asUser(ids[0]);
  await command("pause", { room_id: room });
  await asUser(ids[1], true);
  await assert.rejects(
    command("submit", { room_id: room, note: "暫停提交" }),
    /等待/,
  );
  await asUser(ids[0]);
  await command("resume", { room_id: room });
  for (const member of state.members) {
    await command("review", {
      room_id: room,
      member_id: member.id,
      status: "approved",
    });
    await command("review", {
      room_id: room,
      member_id: member.id,
      status: "approved",
    });
  }
  state = await snapshot(room);
  assert.equal(state.rewards.length, 21);
  for (const team of teams) {
    assert.equal(state.roster.filter((r) => r.team_id === team.id).length, 7);
  }
  assert.equal(
    state.submissions.filter((s) => s.status === "approved").length,
    21,
  );
  await command("end", { room_id: room });
  await asUser(ids[1], true);
  assert.equal((await snapshot(room)).rewards.length, 21);
});
