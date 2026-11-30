import assert from "node:assert/strict";
import { chromium } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";
import { getTestSettings } from "./settings.mjs";

const settings = getTestSettings();
const browser = await chromium.launch({ channel: "chromium", headless: true });
try {
  const guest = await browser.newPage();
  await guest.goto(settings.BASE_URL + "/multiplayer/#dashboard", {
    waitUntil: "domcontentloaded",
  });
  await guest.getByRole("heading", { level: 1, name: "房間總覽" }).waitFor();
  assert.equal(new URL(guest.url()).pathname, "/multiplayer/dashboard/");
  await guest.close();

  const admin = createClient(settings.API_URL, settings.SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const email = "navigation-" + Date.now() + "@example.com";
  const created = await admin.auth.admin.createUser({
    email,
    email_confirm: true,
  });
  if (created.error) throw created.error;
  const link = await admin.auth.admin.generateLink({
    type: "magiclink",
    email,
    options: { redirectTo: settings.BASE_URL + "/multiplayer/" },
  });
  if (link.error) throw link.error;
  const page = await browser.newPage();
  try {
    await page.goto(link.data.properties.action_link, {
      waitUntil: "domcontentloaded",
      timeout: 45000,
    });
  } catch {
    throw new Error("Test account login navigation failed");
  }
  await page.locator("#create button").click();
  await page.locator("#game").waitFor({ state: "visible" });
  const roomCode = await page
    .locator("#game .card strong")
    .first()
    .textContent();
  await page.evaluate(() => {
    location.hash = "dashboard";
  });
  await page.getByRole("heading", { level: 1, name: "房間總覽" }).waitFor();
  assert.equal(new URL(page.url()).pathname, "/multiplayer/dashboard/");
  await page.locator("#room-list [data-open-room]").click();
  await page.locator("#game").waitFor({ state: "visible" });
  await page.getByRole("link", { name: "太極小俠，返回首頁" }).click();
  await page.waitForURL(
    (url) => url.pathname === "/" || url.pathname === "/index.html",
  );
  assert.equal(await page.title(), "心靈拳道：2027 青年盃選手修練版");
  await page.locator("#coachCommandSection").waitFor({ state: "attached" });
  assert.equal(await page.locator("#coachCommandSection").count(), 1);
  const homepageRoom = page
    .locator("#home-room-list article")
    .filter({ hasText: roomCode });
  await homepageRoom.getByRole("link", { name: "管理房間" }).waitFor();
  assert.equal(await page.locator("#home-room-list article").count(), 1);
  await page.evaluate(() => localStorage.removeItem("camp-room"));
  await homepageRoom.getByRole("link", { name: "管理房間" }).click();
  await page.locator("#game").waitFor({ state: "visible" });
  assert.equal(
    await page.locator("#game .card strong").first().textContent(),
    roomCode,
  );
  await page.getByRole("link", { name: "太極小俠，返回首頁" }).click();
  await page.locator("#home-rooms").waitFor();
  await page.getByRole("link", { name: /多人集訓.*房間總覽/ }).click();
  await page.getByRole("heading", { level: 1, name: "房間總覽" }).waitFor();
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.locator("#room-list [data-open-room]").waitFor();
  assert.equal(await page.locator("#game").isHidden(), true);
  await page.locator("#room-list [data-open-room]").click();
  await page.locator("#game").waitFor({ state: "visible" });
  await page.locator("#dashboard-nav").click();
  await page.getByRole("heading", { level: 1, name: "房間總覽" }).waitFor();
  await page.screenshot({
    path: "/tmp/taichi-dashboard-route.png",
    fullPage: true,
  });
  console.log(
    "PASS: original homepage shows owned rooms, room deep link works without browser room cache, title returns to index.html, room dashboard entry, fragment redirect and reload",
  );
} finally {
  await browser.close();
}
