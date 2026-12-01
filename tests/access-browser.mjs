import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chromium } from '@playwright/test';
import { createClient } from '@supabase/supabase-js';
import { getTestSettings } from './settings.mjs';
const settings = getTestSettings();
const admin = createClient(settings.API_URL, settings.SERVICE_ROLE_KEY, {auth:{persistSession:false,autoRefreshToken:false}});
const users = []; const profiles = []; const announcements = [];
const clients = [];
async function makeUser(label) {
  const email = 'access-' + label + '-' + Date.now() + '@example.com';
  const password = crypto.randomUUID();
  const {data,error} = await admin.auth.admin.createUser({email,password,email_confirm:true});
  if(error)throw error; users.push(data.user.id);
  const client = createClient(settings.API_URL,settings.ANON_KEY,{auth:{persistSession:false,autoRefreshToken:false}});
  const login=await client.auth.signInWithPassword({email,password}); if(login.error)throw login.error;
  clients.push(client); return {client,session:login.data.session,id:data.user.id};
}
async function rpc(client,name,args){const {data,error}=await client.rpc(name,args);if(error)throw error;return data;}
async function loginPage(browser,actor) {
  const page = await browser.newPage();
  page.on("pageerror", error => console.error("Browser error:", error.message));
  await page.goto(settings.BASE_URL + '/index.html', {waitUntil:'domcontentloaded'});
  await page.evaluate(({session,ref}) => localStorage.setItem('sb-'+ref+'-auth-token',JSON.stringify(session)),{session:actor.session,ref:new URL(settings.API_URL).hostname.split('.')[0]});
  await page.reload({waitUntil:'domcontentloaded'});
  return page;
}
const browser = await chromium.launch({channel:'chromium',headless:true});
try {
  const coach = await makeUser('coach');
  if (!settings.REMOTE) throw Error('This test requires a selected remote project.');
  assert.match(coach.id,/^[0-9a-f-]{36}$/);
  execFileSync('npx',['supabase','db','query','--remote='+process.env.TAICHI_TEST_PROJECT_REF,'--yes',`insert into private.camp_coaches(user_id) values ('${coach.id}')`],{stdio:['ignore','pipe','pipe']});
  const studentA = await makeUser('player-a'); const studentB = await makeUser('player-b');
  for (const name of ["QA A's <script>", 'QA Player B']) {
    const row=await rpc(coach.client,'camp_add_athlete',{payload:{name,unit:'QA <b>Unit</b>',grade:'小六',division:'小綜合',fist:'38拳',weapon:'無',default_track:'home',request_id:crypto.randomUUID()}});
    profiles.push(row.id);
  }
  const codeA=await rpc(coach.client,'camp_player_code',{target:profiles[0]});
  const codeB=await rpc(coach.client,'camp_player_code',{target:profiles[1]});
  await rpc(studentB.client,'camp_player_login',{login_code:codeB});
  const announcement=await rpc(coach.client,'camp_publish_announcement',{headline:'QA 公告權限測試',content:'測試內容 <script> 不應執行'}); announcements.push(announcement);
  const teacherPage=await loginPage(browser,coach);
  await teacherPage.waitForFunction(()=>document.body.dataset.accessRole==='coach'&&!document.body.classList.contains('access-locked'));
  assert.ok(await teacherPage.locator('#athleteSelect option').count()>=23);
  await teacherPage.locator('#athleteSelect').selectOption(String(profiles[0]));
  await teacherPage.locator('#personalQrBtn').click();
  await teacherPage.waitForFunction(()=>document.querySelector('#personalQrDialog').open && !document.querySelector('#downloadPersonalQrBtn').disabled);
  const share=await teacherPage.locator('#personalQrLink').getAttribute('href');
  assert.equal(new URLSearchParams(new URL(share).hash.slice(1)).get('player_code'),codeA);
  await teacherPage.getByRole('button',{name:'關閉個人 QR Code'}).click();
  const playerPage=await loginPage(browser,studentA);
  await playerPage.locator('#player-login-form input').fill(codeA);
  await playerPage.locator('#player-login-form button').click();
  await playerPage.waitForFunction(()=>document.body.dataset.accessRole==='player'&&!document.body.classList.contains('access-locked'));
  assert.equal(await playerPage.locator('#athleteSelect option').count(),1);
  assert.equal(await playerPage.locator('#athleteSelect').inputValue(),String(profiles[0]));
  assert.equal(await playerPage.locator('#coachCommandSection').isVisible(),false);
  assert.equal(await playerPage.locator('#announcement-form').isVisible(),false);
  assert.equal(await playerPage.locator('#teamDragTrackSection').isVisible(),false);
  await playerPage.locator('#bulletin-list').getByText('QA 公告權限測試', {exact:true}).waitFor();
  await playerPage.evaluate(()=>window.coachToggleApprove(Number(document.querySelector('#athleteSelect').value)));
  const progress=await studentA.client.from('camp_training').select('*'); assert.equal(progress.data.length,0);
  await playerPage.evaluate(()=>window.claimParentHighFive());
  await playerPage.waitForFunction(()=>document.querySelector('#cloud-save-status').textContent==='已儲存至雲端');
  const saved=await studentA.client.from('camp_training').select('*');
  assert.equal(saved.data[0].state.daily.parentHighFiveDone,true);
  assert.equal((await studentB.client.from('camp_training').select('*')).data.length,0);
  const own=await studentB.client.from('camp_athletes').select('id');assert.deepEqual(own.data.map(x=>x.id),[profiles[1]]);
  await teacherPage.locator('#refresh-player-data').click();
  await teacherPage.waitForFunction(()=>document.querySelector('#cloud-save-status').textContent==='已更新雲端進度');
  assert.equal(await teacherPage.evaluate(()=>window.campAccess.states[document.querySelector('#athleteSelect').value].daily.parentHighFiveDone),true);
  const secondDevice=await loginPage(browser,studentA);
  await secondDevice.waitForFunction(()=>document.body.dataset.accessRole==='player'&&!document.body.classList.contains('access-locked'));
  assert.equal(await secondDevice.evaluate(()=>window.campAccess.states[document.querySelector('#athleteSelect').value].daily.parentHighFiveDone),true);
  await secondDevice.goto(settings.BASE_URL+'/index.html?role=coach&athlete='+profiles[1],{waitUntil:'domcontentloaded'});
  await secondDevice.waitForFunction(()=>!document.body.classList.contains('access-locked'));
  assert.equal(await secondDevice.locator('#athleteSelect').inputValue(),String(profiles[0]));
  assert.equal(await secondDevice.locator('#coachCommandSection').isVisible(),false);
  const guest=await browser.newPage();await guest.goto(settings.BASE_URL+'/index.html?role=coach',{waitUntil:'domcontentloaded'});
  await guest.getByRole('heading',{name:'登入你的修練室'}).waitFor();
  assert.equal(await guest.locator('#athleteSelect option').count(),0);
  assert.equal(await guest.locator('main').isVisible(),false);
  await guest.setViewportSize({width:390,height:844});
  assert.ok(await guest.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  console.log('PASS browser: coach all profiles, personal QR, player isolation, bulletin read-only, cloud save, second device, forged role URL, logged-out gate, mobile layout');
} finally {
  // Remove only fixtures created in this run; never modify the original 21 athletes.
  try {
    if(clients[0])for(const id of announcements)await rpc(clients[0],'camp_delete_announcement',{target:id});
    for(const id of users.reverse()) {const {error}=await admin.auth.admin.deleteUser(id);if(error)console.error('Fixture cleanup failed for test account');}
  } finally {await browser.close();}
}
