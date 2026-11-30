import { createClient } from "@supabase/supabase-js";
import { SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY } from "./config.js";
import { listMyRooms, roomStatusNames } from "./rooms.js";

const account = document.getElementById("home-room-account");
const list = document.getElementById("home-room-list");
const refreshButton = document.getElementById("home-refresh-rooms");
const client = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
  auth: { detectSessionInUrl: false },
});
let refreshing = false;

async function refreshRooms() {
  if (refreshing) return;
  refreshing = true;
  refreshButton.disabled = true;
  try {
    const {
      data: { session },
      error,
    } = await client.auth.getSession();
    if (error) throw error;
    list.replaceChildren();
    if (!session) {
      account.textContent =
        "登入原本建立房間的教練 Email，即可找回你的多人房間。";
      return;
    }
    account.textContent = session.user.is_anonymous
      ? "目前使用此瀏覽器的學員身分；教練請先登入建立房間時的 Email。"
      : "已登入 " + session.user.email;
    const rooms = await listMyRooms(client);
    if (!rooms.length) {
      list.textContent = "這個登入身分尚未建立或加入多人房間。";
      return;
    }
    for (const room of rooms) {
      const card = document.createElement("article");
      card.className =
        "rounded-2xl border border-paper-line bg-paper-bg p-4 space-y-2";
      const title = document.createElement("h3");
      title.className = "font-bold text-jade-deep";
      title.textContent = room.title;
      const detail = document.createElement("p");
      detail.className = "text-sm";
      const owned = room.owner_id === session.user.id;
      detail.textContent =
        (owned ? "教練房間" : "已加入") +
        " · " +
        roomStatusNames[room.status] +
        " · 房間碼 " +
        room.code;
      const enter = document.createElement("a");
      enter.className =
        "inline-block rounded-xl bg-jade-deep px-4 py-2 text-white font-bold";
      enter.href = "./multiplayer/?room=" + encodeURIComponent(room.id);
      enter.textContent = owned ? "管理房間" : "進入房間";
      card.append(title, detail, enter);
      list.append(card);
    }
  } catch {
    list.replaceChildren();
    account.textContent =
      "暫時無法讀取房間，請重新整理或到房間總覽確認登入狀態。";
  } finally {
    refreshing = false;
    refreshButton.disabled = false;
  }
}

refreshButton.addEventListener("click", refreshRooms);
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) refreshRooms();
});
// Auth callbacks must not await another Auth operation while its lock is held.
client.auth.onAuthStateChange(() => setTimeout(refreshRooms, 0));
await refreshRooms();
