import { createClient } from "@supabase/supabase-js";
import QRCode from "qrcode";
import { SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY } from "./config.js";
import { listMyRooms, roomStatusNames as statusNames } from "./rooms.js";

const $ = (id) => document.getElementById(id);
const escape = (value) =>
  String(value ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
const params = new URLSearchParams(location.search);
const authCallback = new URLSearchParams(location.hash.slice(1));
let callbackFailed =
  authCallback.has("error") || authCallback.has("error_code");
const callbackExpired = authCallback.get("error_code") === "otp_expired";
if (callbackFailed)
  history.replaceState(null, "", location.pathname + location.search);
const dashboardPath = "/multiplayer/dashboard/";
const returningFromEmail = location.hash.includes("access_token=");
const dashboardRequested =
  location.pathname === dashboardPath ||
  location.hash === "#dashboard" ||
  callbackFailed;
function navigateToDashboard() {
  location.assign(dashboardPath);
}
// Fragment-only navigation does not reload the document or rerun initialization.
window.addEventListener("hashchange", () => {
  if (location.hash === "#dashboard") navigateToDashboard();
  const callback = new URLSearchParams(location.hash.slice(1));
  if (callback.has("error") || callback.has("error_code")) location.reload();
});
if (location.hash === "#dashboard" && location.pathname !== dashboardPath)
  location.replace(dashboardPath);
$("join").elements.code.value = params.get("code") || "";
let client;
let roomId = dashboardRequested
  ? null
  : params.get("room") || localStorage.getItem("camp-room");
if (dashboardRequested) localStorage.removeItem("camp-room");
let channel;
let snapshot;
let email;
let loading = false;
const defaultTask =
  "請教練先確認各隊員程度，再指定適合的定勢或套路片段。練習後說出一個自己的小發現，交由教練驗收。";

function message(text) {
  $("message").textContent = text;
}
function authFeedback(text, state = 'pending') {
  const notice = $("coach-auth-feedback");
  notice.hidden = false;
  notice.dataset.state = state;
  notice.textContent = text;
  $("coach-login-panel").open = true;
  message("");
  notice.scrollIntoView({ block: "nearest" });
}
async function coachAuthRequest(formId, pendingText, operation) {
  const button = $(formId).querySelector('button');
  const original = button.textContent;
  button.textContent = pendingText;
  authFeedback(pendingText);
  let timer;
  try {
    const result = await Promise.race([
      operation(),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('登入服務連線逾時，寄送結果尚未確認。請先檢查信箱與垃圾郵件，確認未收到再重試。')), 20000);
      }),
    ]);
    if (result.error) {
      const error = result.error;
      if (error.status === 429 || ['over_email_send_rate_limit', 'over_request_rate_limit'].includes(error.code))
        throw new Error('登入郵件寄送次數已達限制，請稍後再試，並先檢查信箱中最新的登入郵件。');
      throw error;
    }
    return result;
  } catch (error) {
    const text = error.message || '登入服務暫時無法連線，請稍後重試。';
    authFeedback(text, 'error');
    const handled = new Error(text);
    handled.coachLoginFeedback = true;
    throw handled;
  } finally {
    clearTimeout(timer);
    button.textContent = original;
  }
}
async function run(job) {
  if (loading) return;
  loading = true;
  document.querySelectorAll("button").forEach((b) => (b.disabled = true));
  try {
    await job();
  } catch (error) {
    if (!error.coachLoginFeedback) message(error.message);
  } finally {
    loading = false;
    document.querySelectorAll("button").forEach((b) => (b.disabled = false));
    if (snapshot) render(true);
  }
}
async function rpc(name, args) {
  const { data, error } = await client.rpc(name, args);
  if (error) throw error;
  return data;
}
async function command(action, payload = {}) {
  const id = await rpc("camp_command", {
    action,
    payload: { room_id: roomId, ...payload },
  });
  roomId = id;
  localStorage.setItem("camp-room", id);
  message("");
  await refresh();
}
async function refresh(preserveDraft = true) {
  if (!roomId) return;
  const target = roomId;
  const next = await rpc("camp_snapshot", { target });
  if (roomId !== target) return;
  // Discard delayed reads from before a newer database revision.
  if (
    snapshot?.room.id === next.room.id &&
    snapshot.room.version > next.room.version
  )
    return;
  const sameRoom = snapshot?.room.id === next.room.id;
  snapshot = next;
  render(preserveDraft && sameRoom);
}
function render(preserveDraft = false) {
  const roomURL = "/multiplayer/?room=" + encodeURIComponent(snapshot.room.id);
  if (location.pathname + location.search + location.hash !== roomURL)
    history.replaceState(null, "", roomURL);
  $("page-title").innerHTML = "一起修復<br>靈竹島的竹橋";
  $("page-description").textContent = "和隊友練好每一式，讓每一塊橋板到位。";
  const active = document.activeElement;
  const drafts = preserveDraft
    ? [...$("game").querySelectorAll("form")].map((form) => ({
        id: form.id,
        member: form.dataset.id,
        className: form.className,
        values: [...form.elements]
          .filter((field) => field.name && field.tagName !== "BUTTON")
          .map((field) => ({
            name: field.name,
            value: field.value,
            checked: field.checked,
          })),
        focused: form.contains(active),
        field: active?.name,
        start: active?.selectionStart,
        end: active?.selectionEnd,
      }))
    : [];
  const {
    room,
    is_coach: coach,
    teams,
    members,
    round,
    roster,
    submissions,
    rewards,
  } = snapshot;
  members.sort(
    (a, b) =>
      a.nickname.localeCompare(b.nickname, "zh-Hant") ||
      a.id.localeCompare(b.id),
  );
  $("dashboard").hidden = true;
  $("entry").hidden = true;
  $("game").hidden = false;
  $("signout").hidden = false;
  const me = members.find((m) => m.is_me);
  const ownSubmission = submissions.find((s) => s.member_id === me?.id);
  $("game").innerHTML = `
    <div class="card"><div class="row"><h2>${escape(room.title)}</h2><span>${statusNames[room.status]}</span></div>
    <p>房間碼 <strong>${escape(room.code)}</strong> · ${members.length} 位隊員</p>
    ${coach && room.status === "lobby" ? '<canvas id="qr" aria-label="加入房間 QR Code"></canvas><p id="join-link"></p>' : ""}
    ${round ? `<h3>本回合任務</h3><p>${escape(round.task)}</p>` : ""}
    </div>
    <div class="grid">${teams
      .map((team) => {
        const teamRoster = roster.filter((x) => x.team_id === team.id);
        const done = teamRoster.filter((x) =>
          rewards.some((w) => w.member_id === x.member_id),
        ).length;
        const cleared = teamRoster.length > 0 && done === teamRoster.length;
        return `<section class="card"><h2>${escape(team.name)}</h2>
      <p>${done}／${teamRoster.length} 塊橋板</p>
      <div class="bridge" aria-label="已修復 ${done} 塊，共 ${teamRoster.length} 塊">
      ${teamRoster.map((x) => `<span class="plank ${rewards.some((w) => w.member_id === x.member_id) ? "done" : ""}"></span>`).join("")}
      </div>${cleared ? '<p class="success">竹橋修復完成！全隊一起過橋。</p>' : ""}
      <p>${
        members
          .filter((m) => m.team_id === team.id)
          .map((m) => escape(m.nickname))
          .join("、") || "等待隊員加入"
      }</p></section>`;
      })
      .join("")}</div>
    ${
      coach
        ? coachPanel()
        : `<section class="card"><h2>${escape(me?.nickname)}的任務</h2>
    ${
      room.status === "lobby"
        ? "<p>等待教練分隊並確認出席名單。</p>"
        : !roster.some((x) => x.member_id === me?.id)
          ? "<p>你未列入本回合，請向教練確認下次場次。</p>"
          : ownSubmission?.status === "approved"
            ? '<p class="success">驗收通過，你已為小隊修好一塊橋板！</p>'
            : ownSubmission?.status === "pending"
              ? "<p>已提交，等待教練驗收。</p>"
              : `<p>${ownSubmission?.status === "returned" ? "請依教練回饋再練習一次。" : "完成練習後，記下自己的小發現。"}</p>
      <form id="submit"><label>今天的小發現<textarea name="note" required maxlength="500"></textarea></label><button ${room.status !== "active" ? "disabled" : ""}>送請教練驗收</button></form>`
    }
    ${ownSubmission?.feedback ? `<p>教練回饋　${escape(ownSubmission.feedback)}</p>` : ""}</section>`
    }
    <button id="leave" class="secondary">返回房間總覽</button>`;
  bindGame();
  for (const draft of drafts) {
    const form = draft.id
      ? $(draft.id)
      : [...document.querySelectorAll("form")].find(
          (form) =>
            form.dataset.id === draft.member &&
            form.className === draft.className,
        );
    if (form) {
      for (const value of draft.values) {
        const field = form.elements.namedItem(value.name);
        if (field && field.tagName !== "BUTTON") {
          field.value = value.value;
          if (field.type === "checkbox") field.checked = value.checked;
        }
      }
      if (draft.focused) {
        const field = form.elements.namedItem(draft.field);
        field?.focus();
        if (field?.setSelectionRange && draft.start != null)
          field.setSelectionRange(draft.start, draft.end);
      }
    }
  }
  if (coach && room.status === "lobby") {
    const url = new URL(location.href);
    url.search = "";
    url.searchParams.set("code", room.code);
    $("join-link").textContent = url.href;
    QRCode.toCanvas($("qr"), url.href, { width: 200 }).catch((error) =>
      message(error.message),
    );
  }
  if (loading)
    document
      .querySelectorAll("button")
      .forEach((button) => (button.disabled = true));
}
function coachPanel() {
  const { room, teams, members, submissions } = snapshot;
  if (room.status === "lobby")
    return `<section class="card"><h2>確認出席與分隊</h2>
  ${members
    .map(
      (m) => `<form class="assign member" data-id="${m.id}">
  <strong>${escape(m.nickname)}</strong><label>隊伍<select name="team_id"><option value="">請分隊</option>
  ${teams.map((t) => `<option value="${t.id}" ${m.team_id === t.id ? "selected" : ""}>${escape(t.name)}</option>`).join("")}</select></label>
  <label><span><input style="width:auto" type="checkbox" name="present" ${m.present ? "checked" : ""}> 本回合出席</span></label><button>儲存隊員設定</button></form>`,
    )
    .join("")}
  <form id="start"><label>本回合練習與通過條件<textarea name="task" required maxlength="1000">${defaultTask}</textarea></label>
  <button>確認名單並開關</button></form></section>`;
  return `<section class="card"><h2>教練驗收</h2>
  <div class="row">${room.status === "active" ? '<button data-command="pause">暫停</button>' : ""}
  ${room.status === "paused" ? '<button data-command="resume">繼續</button>' : ""}
  ${room.status !== "ended" ? '<button data-command="end" class="secondary">結束本場</button>' : ""}</div>
  ${
    submissions
      .filter((s) => s.status === "pending")
      .map(
        (s) => `<form class="review member" data-id="${s.member_id}">
  <strong>${escape(members.find((m) => m.id === s.member_id)?.nickname)}</strong><p>${escape(s.note)}</p>
  <label>教練回饋<textarea name="feedback" maxlength="500"></textarea></label>
  <div class="row"><button name="decision" value="approved">通過驗收</button><button name="decision" value="returned" class="secondary">回饋後重練</button></div></form>`,
      )
      .join("") || "<p>目前沒有待驗收的提交。</p>"
  }</section>`;
}
function onForm(id, handler) {
  const form = $(id);
  if (form)
    form.onsubmit = (event) => {
      event.preventDefault();
      const data = Object.fromEntries(new FormData(form));
      run(() => handler(data, event, form));
    };
}
function bindGame() {
  onForm("start", (data) => command("start", data));
  onForm("submit", (data) => command("submit", data));
  document.querySelectorAll(".assign").forEach(
    (form) =>
      (form.onsubmit = (event) => {
        event.preventDefault();
        run(() =>
          command("assign", {
            member_id: form.dataset.id,
            team_id: form.elements.team_id.value || null,
            present: form.elements.present.checked,
          }),
        );
      }),
  );
  document.querySelectorAll(".review").forEach(
    (form) =>
      (form.onsubmit = (event) => {
        event.preventDefault();
        run(() =>
          command("review", {
            member_id: form.dataset.id,
            feedback: form.elements.feedback.value,
            status: event.submitter.value,
          }),
        );
      }),
  );
  document.querySelectorAll("[data-command]").forEach(
    (button) =>
      (button.onclick = () => {
        if (
          button.dataset.command === "end" &&
          !confirm("結束後將關閉本場提交與驗收，確定結束？")
        )
          return;
        run(() => command(button.dataset.command));
      }),
  );
  $("leave").onclick = navigateToDashboard;
}

async function loadDashboard() {
  const {
    data: { session },
    error,
  } = await client.auth.getSession();
  if (error) throw error;
  const user = session?.user;
  const isCoach = user && !user.is_anonymous;
  $("login-status").dataset.loginRole = isCoach ? "coach" : user ? "player" : "guest";
  $("login-status").textContent = isCoach
    ? "教練已登入 · " + user.email
    : user
      ? "目前為學員身分（此瀏覽器）"
      : "尚未登入教練帳號";
  if (callbackFailed) {
    $("auth-notice").hidden = false;
    $("auth-notice-title").textContent = callbackExpired
      ? "這次登入連結已失效"
      : "這次登入驗證未完成";
    $("auth-notice-text").textContent = isCoach
      ? "此連結驗證失敗，但目前仍已登入 " + user.email + "，可從我的房間繼續。"
      : "連結可能已過期或已被使用。請重新申請登入郵件，並開啟最新那封郵件中的連結。";
    $("retry-login").hidden = !!isCoach;
  }
  $("signout").hidden = !user;
  $("create").hidden = !isCoach;
  $("email").hidden = !!isCoach;
  $("signup-help").hidden = !!isCoach;
  $("email-limit").hidden = !!isCoach;
  $("entry").querySelector("summary").textContent = isCoach
    ? "建立教練房間"
    : "教練帳號・註冊／登入";
  if (isCoach) $("entry").querySelector("details").open = true;
  if (callbackFailed && !isCoach)
    $("entry").querySelector("details").open = true;
  $("account-status").textContent = user
    ? isCoach
      ? "已登入 " + user.email
      : "學員身分已保存在此瀏覽器。"
    : "登入後可查看你建立或加入的房間。";
  if (!user) {
    $("room-list").textContent =
      "教練請在下方註冊／登入，學員可使用房間碼加入集訓。";
    return;
  }
  // RLS returns only rooms owned by, or joined by, the current identity.
  const rooms = await listMyRooms(client);
  $("room-list").innerHTML = rooms.length
    ? rooms
        .map(
          (room) => `
    <article class="room-card" data-room-id="${escape(room.id)}">
      <h3>${escape(room.title)}</h3>
      <p>${room.owner_id === user.id ? "教練房間" : "已加入"} · ${statusNames[room.status]}</p>
      <p>房間碼 <strong>${escape(room.code)}</strong></p>
      <button type="button" data-open-room="${escape(room.id)}">${room.owner_id === user.id ? "管理房間" : "進入房間"}</button>
    </article>`,
        )
        .join("")
    : "目前沒有房間。教練可在下方建立房間，學員可使用房間碼加入。";
  $("room-list")
    .querySelectorAll("[data-open-room]")
    .forEach((button) => {
      button.onclick = () =>
        run(async () => {
          roomId = button.dataset.openRoom;
          snapshot = null;
          localStorage.setItem("camp-room", roomId);
          await enter();
        });
    });
}

async function showDashboard() {
  roomId = null;
  snapshot = null;
  localStorage.removeItem("camp-room");
  history.replaceState(null, "", dashboardPath);
  if (channel) await client.removeChannel(channel);
  channel = null;
  $("game").hidden = true;
  $("entry").hidden = false;
  $("dashboard").hidden = false;
  $("page-title").textContent = "房間總覽";
  $("page-description").textContent =
    "選擇已建立或加入的房間，繼續今天的集訓。";
  $("connection").textContent = "尚未進入房間";
  await loadDashboard();
}
async function subscribe() {
  if (channel) await client.removeChannel(channel);
  channel = client
    .channel("camp:" + roomId, { config: { private: true } })
    .on("system", {}, (payload) => {
      if (payload.extension !== "postgres_changes") return;
      $("connection").textContent =
        payload.status === "ok" ? "房間已連線" : "同步連線異常";
      if (payload.status === "ok")
        refresh().catch((error) => message(error.message));
    })
    .on(
      "postgres_changes",
      {
        event: "UPDATE",
        schema: "public",
        table: "camp_rooms",
        filter: "id=eq." + roomId,
      },
      () => refresh().catch((error) => message(error.message)),
    )
    .subscribe((status) => {
      if (status !== "SUBSCRIBED") $("connection").textContent = "重新連線中";
      if (status === "SUBSCRIBED")
        refresh().catch((error) => message(error.message));
    });
}
async function enter() {
  await refresh();
  await subscribe();
}
if (!SUPABASE_URL || !SUPABASE_PUBLISHABLE_KEY) {
  message("多人遊戲等待連線設定。請由管理者設定 Supabase 專案後開放集訓。");
  document.querySelectorAll("button").forEach((b) => (b.disabled = true));
} else {
  client = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY);
  onForm("join", async (data) => {
    const {
      data: { session },
    } = await client.auth.getSession();
    if (!session) {
      const { error } = await client.auth.signInAnonymously();
      if (error) throw error;
      $("login-status").textContent = "目前為學員身分（此瀏覽器）";
    }
    await command("join", data);
    await subscribe();
  });
  onForm("email", async (data) => {
    email = data.email.trim();
    await coachAuthRequest('email', '正在寄送登入郵件…', () => client.auth.signInWithOtp({
      email,
      options: {
        emailRedirectTo: new URL("/multiplayer/", location.href).href,
        shouldCreateUser: true,
      },
    }));
    callbackFailed = false;
    $("auth-notice").hidden = true;
    $("verify").hidden = false;
    authFeedback(
      "登入郵件已寄出至 " + email + "。請開啟最新郵件的登入連結完成登入；若未看到，請檢查垃圾郵件。寄出郵件尚不代表已登入。",
      'success',
    );
    $("coach-auth-feedback").scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  });
  onForm("verify", async (data) => {
    const { error } = await client.auth.verifyOtp({
      email,
      token: data.token,
      type: "email",
    });
    if (error) throw error;
    roomId = null;
    snapshot = null;
    callbackFailed = false;
    await showDashboard();
    $("auth-notice").hidden = true;
    $("verify").hidden = true;
    message("教練已登入，可以建立房間。");
  });
  onForm("create", async (data) => {
    await command("create", data);
    await subscribe();
  });
  $("signout").onclick = () =>
    run(async () => {
      await client.auth.signOut();
      localStorage.removeItem("camp-room");
      location.reload();
    });
  $("dashboard-nav").onclick = navigateToDashboard;
  $("retry-login").onclick = () => {
    $("entry").querySelector("details").open = true;
    $("email").hidden = false;
    $("email").scrollIntoView({ block: "center" });
    $("email").elements.email.focus();
  };
  $("refresh-rooms").onclick = () => run(loadDashboard);
  await run(loadDashboard);
  const {
    data: { session },
  } = await client.auth.getSession();
  if (session) {
    if (returningFromEmail && !session.user.is_anonymous) {
      roomId = null;
      localStorage.removeItem("camp-room");
      message("教練已登入，可以建立房間。");
    }
    if (!session.user.is_anonymous)
      $("entry").querySelector("details").open = true;
    $("create").hidden = !!session.user.is_anonymous;
    $("signout").hidden = false;
    if (roomId)
      await run(async () => {
        try {
          await enter();
        } catch (error) {
          await showDashboard();
          throw error;
        }
      });
  }
  window.addEventListener("online", () => roomId && run(enter));
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) {
      const job = roomId ? refresh : loadDashboard;
      job().catch((error) => message(error.message));
    }
  });
}
