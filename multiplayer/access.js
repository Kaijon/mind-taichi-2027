import { createClient } from '@supabase/supabase-js';
import { SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY } from './config.js';

export const client = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
  auth: { detectSessionInUrl: false },
});
const $ = id => document.getElementById(id);
const clone = value => JSON.parse(JSON.stringify(value));
let states = {}, portraits = {}, revisions = {};
let coach = false, ready = false, flushing, timer;
const pending = new Map();
const imported = new Set();
let sessionId;

async function rpc(name, args) {
  const { data, error } = await client.rpc(name, args);
  if (error) throw error;
  return data;
}
function status(message) { $('cloud-save-status').textContent = message; }
function queue(id) {
  pending.set(Number(id), { state: clone(states[id] || {}), portrait: portraits[id] || null });
  status('變更待儲存，請稍候…');
  clearTimeout(timer);
  timer = setTimeout(() => flush().catch(() => {}), 400);
}
async function flush() {
  if (flushing) { await flushing; if (pending.size) return flush(); return; }
  if (!pending.size) return;
  flushing = (async () => {
    try {
      while (pending.size) {
        const [id, value] = pending.entries().next().value;
        const revision = await rpc('camp_save_training', {
          target: id, data: value.state, picture: value.portrait,
          expected_revision: revisions[id] || 0,
        });
        revisions[id] = revision;
        imported.add(id);
        if (pending.get(id) === value) pending.delete(id);
      }
      status('已儲存至雲端');
    } catch (error) {
      status('尚未儲存：' + error.message + '。請保留此頁，檢查網路或重新整理。');
      throw error;
    }
  })();
  try { await flushing; } finally { flushing = null; }
}

window.campAccess = {
  get isCoach() { return coach; },
  get states() { return clone(states); },
  get portraits() { return clone(portraits); },
  ensureState(id, value) { if (!states[id]) states[id] = clone(value); },
  saveStates(all) {
    for (const [id, value] of Object.entries(all)) {
      if (JSON.stringify(states[id]) === JSON.stringify(value)) continue;
      states[id] = clone(value); queue(id);
    }
  },
  savePortraits(all) {
    for (const id of Object.keys(states)) {
      if ((portraits[id] || null) === (all[id] || null)) continue;
      if (all[id]) portraits[id] = all[id]; else delete portraits[id];
      queue(id);
    }
  },
  async sharePlayer(id) {
    if (!coach) throw new Error('只有教練可以分享選手登入入口');
    const code = await rpc('camp_player_code', { target: Number(id) });
    const url = new URL('/index.html', location.origin);
    url.hash = new URLSearchParams({ player_code: code }).toString();
    return url.toString();
  },
  flush,
};
window.addEventListener('beforeunload', event => {
  if (pending.size) { event.preventDefault(); event.returnValue = ''; }
});

async function renderBoard() {
  const { data, error } = await client.from('camp_announcements').select('id,title,body,created_at').order('created_at', { ascending: false }).limit(100);
  if (error) throw error;
  const list = $('bulletin-list'); list.replaceChildren();
  if (!data.length) { list.textContent = '目前沒有公告。'; return; }
  for (const item of data) {
    const card = document.createElement('article'); card.className = 'access-announcement';
    const heading = document.createElement('h3'); heading.textContent = item.title;
    const body = document.createElement('p'); body.textContent = item.body; body.style.whiteSpace = 'pre-wrap';
    const date = document.createElement('small'); date.textContent = new Date(item.created_at).toLocaleString('zh-TW');
    card.append(heading, date, body);
    if (coach) {
      const button = document.createElement('button'); button.textContent = '刪除公告';
      button.addEventListener('click', async () => {
        button.disabled = true;
        try { await rpc('camp_delete_announcement', { target: item.id }); await renderBoard(); }
        catch (error) { $('bulletin-status').textContent = error.message; button.disabled = false; }
      });
      card.append(button);
    }
    list.append(card);
  }
}
$('refresh-bulletin').addEventListener('click', () => renderBoard().catch(e => $('bulletin-status').textContent = e.message));
$('announcement-form').addEventListener('submit', async event => {
  event.preventDefault(); const button = event.target.querySelector('button'); button.disabled = true;
  try {
    const form = new FormData(event.target);
    await rpc('camp_publish_announcement', { headline: form.get('headline'), content: form.get('content') });
    event.target.reset(); await renderBoard(); $('bulletin-status').textContent = '公告已發布。';
  } catch (error) { $('bulletin-status').textContent = error.message; }
  finally { button.disabled = false; }
});
$('player-login-form').addEventListener('submit', async event => {
  event.preventDefault(); const button = event.target.querySelector('button'); button.disabled = true;
  try {
    let { data: { session }, error } = await client.auth.getSession();
    if (error) throw error;
    if (!session) { const result = await client.auth.signInAnonymously(); if (result.error) throw result.error; }
    await rpc('camp_player_login', { login_code: event.target.elements.code.value.trim() });
    location.replace('/index.html');
  } catch (error) { $('access-message').textContent = error.message; }
  finally { button.disabled = false; }
});
$('access-signout').addEventListener('click', async () => {
  try {
    await flush();
    const { error } = await client.auth.signOut(); if (error) throw error;
    location.replace('/index.html');
  } catch (error) { status(error.message); }
});
$('add-athlete-form').addEventListener('submit', async event => {
  event.preventDefault(); const button = event.target.querySelector('button'); button.disabled = true;
  try {
    await flush();
    const payload = Object.fromEntries(new FormData(event.target));
    payload.request_id = event.target.dataset.requestId ||= crypto.randomUUID();
    payload.division = payload.grade.slice(0, 1) + payload.division;
    const row = await rpc('camp_add_athlete', { payload });
    location.assign('/index.html?athlete=' + row.id);
  } catch (error) { $('athlete-roster-feedback').textContent = error.message; button.disabled = false; }
});
$('reset-player-code').addEventListener('click', async () => {
  const id = Number($('athleteSelect').value);
  if (!confirm('重設後，這位選手的舊登入碼、QR Code 與所有已登入裝置都會失效。確定重設？')) return;
  try {
    await rpc('camp_player_code', { target: id, reset_code: true });
    $('access-tools-status').textContent = '登入碼已重設。請重新取得個人 QR Code 分享給選手。';
  } catch (error) { $('access-tools-status').textContent = error.message; }
});
$('import-legacy-data').addEventListener('click', async () => {
  if (!coach) return;
  try {
    const old = JSON.parse(localStorage.getItem('youth_cup_2027_player_edition_v5') || '{}');
    const pictures = JSON.parse(localStorage.getItem('youth_cup_2027_portraits_v4') || '{}');
    let count = 0;
    for (const athlete of window.campAccess.athletes) {
      if (!old[athlete.id] || imported.has(athlete.id)) continue;
      states[athlete.id] = old[athlete.id];
      if (pictures[athlete.id]) portraits[athlete.id] = pictures[athlete.id];
      queue(athlete.id); count++;
    }
    await flush(); window.refreshCampState?.();
    $('access-tools-status').textContent = `已匯入 ${count} 位選手的舊紀錄；雲端已有紀錄的選手不會覆蓋。`;
  } catch (error) { $('access-tools-status').textContent = error.message; }
});

async function boot() {
  const { data: { session }, error } = await client.auth.getSession();
  if (error) throw error;
  sessionId = session?.user.id;
  const fragment = new URLSearchParams(location.hash.slice(1));
  const code = fragment.get('player_code');
  if (code) {
    $('player-login-form').elements.code.value = code;
    history.replaceState(null, '', location.pathname);
    $('access-message').textContent = '已讀取選手登入碼，請按「選手登入」。請勿分享你的個人登入碼。';
  }
  if (session) {
    $('access-signout').hidden = false;
    coach = await rpc('camp_is_coach');
  }
  if (code) return; // Never replace another person's active identity merely by scanning a QR.
  if (!session) { $('access-message').textContent = '請使用教練 Email，或輸入教練提供的選手登入碼。'; return; }
  const profiles = await client.from('camp_athletes').select('id,name,unit,grade,division,fist,weapon,default_track,partner_id').order('id');
  if (profiles.error) throw profiles.error;
  if (!profiles.data.length) { $('access-message').textContent = '此帳號尚未綁定選手。請輸入教練提供的登入碼，或以已授權的教練 Email 登入。'; return; }
  const progress = await client.from('camp_training').select('*');
  if (progress.error) throw progress.error;
  for (const row of progress.data) {
    states[row.athlete_id] = row.state; revisions[row.athlete_id] = row.revision;
    if (row.portrait) portraits[row.athlete_id] = row.portrait;
    imported.add(row.athlete_id);
  }
  window.campAccess.athletes = profiles.data.map(row => ({ ...row, defaultTrack: row.default_track, partnerId: row.partner_id }));
  document.body.dataset.accessRole = coach ? 'coach' : 'player';
  $('access-login-panel').hidden = true;
  $('refresh-player-data').hidden = false;
  $('access-identity').textContent = coach ? '教練已登入 · ' + session.user.email : '選手已登入 · ' + profiles.data[0].name;
  $('access-signout').hidden = false;
  $('bulletin-board').hidden = false;
  $('announcement-form').hidden = !coach;
  $('coach-access-tools').hidden = !coach;
  $('access-roster').hidden = !coach;
  status('已載入雲端紀錄');
  window.dispatchEvent(new Event('camp-access-ready'));
  document.body.classList.remove('access-locked');
  ready = true;
  await renderBoard();
}
client.auth.onAuthStateChange((event, session) => {
  if (ready && (session?.user.id !== sessionId || event === 'SIGNED_OUT')) {
    // Hide cached records immediately when another tab changes identity.
    document.body.classList.add('access-locked');
    states = {}; portraits = {}; pending.clear();
    location.reload();
  }
});
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && ready) renderBoard().catch(e => $('bulletin-status').textContent = e.message);
});
boot().catch(error => { $('access-message').textContent = '無法載入：' + error.message + '。請重新整理後重試。'; });

async function refreshTraining() {
  if (!ready || pending.size || flushing) return;
  if (!coach) {
    const allowed = await client.from('camp_athletes').select('id');
    if (allowed.error) throw allowed.error;
    if (!allowed.data.length) {
      ready = false; states = {}; portraits = {};
      document.body.classList.add('access-locked'); location.reload(); return;
    }
  }
  const {data, error} = await client.from('camp_training').select('*');
  if (error) throw error;
  if (pending.size || flushing || !ready) return;
  for (const row of data) {
    if (row.revision < (revisions[row.athlete_id] || 0)) continue;
    states[row.athlete_id] = row.state; revisions[row.athlete_id] = row.revision;
    if (row.portrait) portraits[row.athlete_id] = row.portrait; else delete portraits[row.athlete_id];
    imported.add(row.athlete_id);
  }
  window.refreshCampState?.(); status('已更新雲端進度');
}
$('refresh-player-data').addEventListener('click', async () => {
  try { await flush(); await refreshTraining(); } catch(error) { status(error.message); }
});
setInterval(() => {
  if (!document.hidden) refreshTraining().catch(error => status('更新失敗：' + error.message));
}, 30000);
