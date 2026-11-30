import assert from "node:assert/strict";
import { getTestSettings } from "./settings.mjs";
import { createClient } from "@supabase/supabase-js";
const settings = getTestSettings();
const options = { auth: { persistSession: false, autoRefreshToken: false } };
const admin = createClient(
  settings.API_URL,
  settings.SERVICE_ROLE_KEY,
  options,
);
const coach = createClient(settings.API_URL, settings.ANON_KEY, options);
const email = "test-" + Date.now() + "@example.com";
const password = crypto.randomUUID();
const { data: created, error: createError } = await admin.auth.admin.createUser(
  { email, password, email_confirm: true },
);
if (createError) throw createError;
const clients = [];
try {
  const { error } = await coach.auth.signInWithPassword({ email, password });
  if (error) throw error;
  async function command(client, action, payload = {}) {
    const { data, error } = await client.rpc("camp_command", {
      action,
      payload,
    });
    if (error) throw error;
    return data;
  }
  async function snapshot(client, id) {
    const { data, error } = await client.rpc("camp_snapshot", { target: id });
    if (error) throw error;
    return data;
  }
  const room = await command(coach, "create", { title: "真實同步測試" });
  let state = await snapshot(coach, room);
  for (let i = 0; i < 21; i++) {
    const child = createClient(settings.API_URL, settings.ANON_KEY, options);
    const { error } = await child.auth.signInAnonymously();
    if (error) throw error;
    clients.push(child);
    await command(child, "join", {
      code: state.room.code,
      nickname: "試玩" + i,
    });
  }
  state = await snapshot(coach, room);
  for (let i = 0; i < 21; i++)
    await command(coach, "assign", {
      room_id: room,
      member_id: state.members[i].id,
      team_id: state.teams[i % 3].id,
      present: true,
    });
  await command(coach, "start", { room_id: room, task: "測試動作與觀察" });
  let notifications = 0;
  const channel = clients[0].channel("camp:" + room, {
    config: { private: true },
  });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error("Realtime database listener timeout")),
      30000,
    );
    channel
      .on("system", {}, (payload) => {
        if (payload.extension !== "postgres_changes") return;
        if (payload.status === "ok") {
          clearTimeout(timer);
          resolve();
        } else {
          clearTimeout(timer);
          reject(new Error(JSON.stringify(payload)));
        }
      })
      .on(
        "postgres_changes",
        {
          event: "UPDATE",
          schema: "public",
          table: "camp_rooms",
          filter: "id=eq." + room,
        },
        () => notifications++,
      )
      .subscribe();
  });
  await Promise.all(
    clients.map((child) =>
      command(child, "submit", { room_id: room, note: "我完成了練習" }),
    ),
  );
  await Promise.all(
    state.members.flatMap((member) =>
      [1, 2].map(() =>
        command(coach, "review", {
          room_id: room,
          member_id: member.id,
          status: "approved",
        }),
      ),
    ),
  );
  const deadline = Date.now() + 10000;
  while (!notifications && Date.now() < deadline)
    await new Promise((resolve) => setTimeout(resolve, 100));
  assert.ok(
    notifications > 0,
    "Database changes delivered to authenticated room member",
  );
  for (const child of clients) {
    const view = await snapshot(child, room);
    assert.equal(view.rewards.length, 21);
    assert.equal(view.submissions.length, 1);
  }
  const outsider = createClient(settings.API_URL, settings.ANON_KEY, options);
  await outsider.auth.signInAnonymously();
  clients.push(outsider);
  const denied = await outsider.rpc("camp_snapshot", { target: room });
  assert.ok(denied.error);
  const hiddenRooms = await outsider
    .from("camp_rooms")
    .select("id")
    .eq("id", room);
  assert.ifError(hiddenRooms.error);
  assert.deepEqual(
    hiddenRooms.data,
    [],
    "Room dashboard must hide other users' rooms",
  );
  const forbiddenChannel = outsider.channel("camp:" + room, {
    config: { private: true },
  });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error("Outsider channel test timeout")),
      15000,
    );
    forbiddenChannel.subscribe((status) => {
      if (status === "CHANNEL_ERROR") {
        clearTimeout(timer);
        resolve();
      }
      if (status === "SUBSCRIBED") {
        clearTimeout(timer);
        reject(new Error("Outsider joined private room channel"));
      }
    });
  });
  await outsider.removeChannel(forbiddenChannel);
  console.log(
    "PASS: 21 authenticated players, three teams, concurrent submissions, duplicate concurrent approvals, Realtime event delivery and room isolation",
  );
  await clients[0].removeChannel(channel);
} finally {
  await coach.removeAllChannels();
  for (const client of clients) await client.removeAllChannels();
  // Test data is retained in the selected test project for inspection.
  console.log(
    settings.REMOTE
      ? "Cloud integration run finished."
      : "Local integration run finished.",
  );
}
