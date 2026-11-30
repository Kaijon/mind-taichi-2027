import { createClient } from "@supabase/supabase-js";
import { chromium } from "@playwright/test";
import { getTestSettings } from "./settings.mjs";
import assert from "node:assert/strict";

const settings = getTestSettings();
const email = "browser-" + Date.now() + "@example.com";
const browser = await chromium.launch({ channel: "chromium", headless: true });
const errors = [];
try {
  const guestPage = await browser.newPage();
  await guestPage.goto(settings.BASE_URL + "/multiplayer/#dashboard", {
    waitUntil: "domcontentloaded",
  });
  await guestPage
    .getByRole("heading", { level: 1, name: "房間總覽" })
    .waitFor();
  assert.equal(new URL(guestPage.url()).pathname, "/multiplayer/dashboard/");
  await guestPage.close();
  const coachContext = await browser.newContext();
  const coachPage = await coachContext.newPage();
  coachPage.on("pageerror", (error) => errors.push(error.message));
  if (settings.REMOTE) {
    const admin = createClient(settings.API_URL, settings.SERVICE_ROLE_KEY, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const created = await admin.auth.admin.createUser({
      email,
      email_confirm: true,
    });
    if (created.error) throw created.error;
    const generated = await admin.auth.admin.generateLink({
      type: "magiclink",
      email,
      options: { redirectTo: settings.BASE_URL + "/multiplayer/" },
    });
    if (generated.error) throw generated.error;
    // generateLink exercises the callback without sending an external email.
    try {
      await coachPage.goto(generated.data.properties.action_link, {
        waitUntil: "domcontentloaded",
        timeout: 45000,
      });
    } catch (error) {
      const reason = error.message
        .split("\n")[0]
        .replace(/https?:\/\/\S+/g, "[URL]");
      throw new Error("Cloud email-link callback navigation failed: " + reason);
    }
  } else {
    await coachPage.goto(settings.BASE_URL + "/multiplayer/");
    await coachPage.locator("summary").click();
    await coachPage.locator("#email input").fill(email);
    await coachPage.locator("#email button").click();
    await coachPage.locator("#verify").waitFor();
    let token;
    const mailDeadline = Date.now() + 15000;
    while (!token && Date.now() < mailDeadline) {
      const response = await fetch(settings.MAILPIT_URL + "/api/v1/messages");
      const inbox = await response.json();
      const mail = inbox.messages.find((message) =>
        message.To.some((to) => to.Address === email),
      );
      token = mail?.Snippet.match(/\b\d{6}\b/)?.[0];
      if (!token) await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.ok(token, "Coach login OTP delivered to local test inbox");
    await coachPage.locator("#verify input").fill(token);
    await coachPage.locator("#verify button").click();
  }
  await coachPage.locator("#create").waitFor();
  await coachPage.locator("#create button").click();
  await coachPage.locator("#game").waitFor({ state: "visible" });
  await coachPage.waitForFunction(
    () => document.getElementById("qr")?.width === 200,
  );
  const code = await coachPage
    .locator("#game .card strong")
    .first()
    .textContent();
  assert.equal(await coachPage.title(), "太極小俠：靈竹島修復計畫");
  // Changing only the fragment in an existing tab must change the visible view.
  await coachPage.evaluate(() => {
    location.hash = "dashboard";
  });
  await coachPage
    .locator("#dashboard")
    .waitFor({ state: "visible", timeout: 5000 });
  assert.equal(new URL(coachPage.url()).pathname, "/multiplayer/dashboard/");
  await coachPage
    .getByRole("heading", { level: 1, name: "房間總覽" })
    .waitFor();
  await coachPage.locator("#room-list [data-open-room]").click();
  await coachPage.locator("#game").waitFor({ state: "visible" });
  await coachPage.locator("#dashboard-nav").click();
  assert.equal(await coachPage.locator("#game").isHidden(), true);
  const coachRoom = coachPage
    .locator("#room-list .room-card")
    .filter({ hasText: code });
  await coachRoom.getByRole("button", { name: "管理房間" }).waitFor();
  assert.match(await coachRoom.textContent(), /教練房間/);
  await coachPage.reload();
  await coachRoom.getByRole("button", { name: "管理房間" }).click();
  await coachPage.locator("#game").waitFor({ state: "visible" });
  const children = [];
  for (const nickname of ["小竹", "小鶴"]) {
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
    });
    const page = await context.newPage();
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(settings.BASE_URL + "/multiplayer/?code=" + code);
    await page.locator("[name=nickname]").fill(nickname);
    await page.locator("#join button").click();
    await page.locator("#game").waitFor({ state: "visible" });
    children.push({ context, page });
  }
  await children[0].page.locator("#dashboard-nav").click();
  const studentRoom = children[0].page
    .locator("#room-list .room-card")
    .filter({ hasText: code });
  await studentRoom.getByRole("button", { name: "進入房間" }).click();
  await children[0].page.locator("#game").waitFor({ state: "visible" });
  await coachPage.locator(".assign").nth(1).waitFor();
  for (let i = 0; i < 2; i++) {
    const form = coachPage.locator(".assign").nth(i);
    await form.locator("select").selectOption({ index: 1 });
    await form.locator("button").click();
    await coachPage.waitForFunction(
      () => !document.querySelector(".assign button").disabled,
    );
  }
  await coachPage
    .locator("#start textarea")
    .fill("依各自程度練習教練指定動作，觀察眼神與方向。");
  await coachPage.locator("#start button").click();
  for (const child of children) await child.page.locator("#submit").waitFor();
  // A teammate's update must preserve the reflection currently being typed.
  await children[1].page.locator("#submit textarea").fill("我的草稿");
  await children[1].page.locator("h1").click();
  await children[0].page.locator("#submit textarea").fill("今天眼神跟著手走");
  await children[0].page.locator("#submit button").click();
  await coachPage.locator(".review").waitFor();
  await children[1].page.waitForTimeout(1000);
  assert.equal(
    await children[1].page.locator("#submit textarea").inputValue(),
    "我的草稿",
  );
  await children[1].page.locator("#submit button").click();
  await coachPage.locator(".review").nth(1).waitFor();
  while (await coachPage.locator(".review").count()) {
    await coachPage
      .locator(".review")
      .first()
      .locator("[value=approved]")
      .click();
    await coachPage.waitForFunction(
      () => !document.querySelector("[data-command=pause]").disabled,
    );
  }
  for (const child of children) {
    await child.page.getByText("竹橋修復完成！全隊一起過橋。").waitFor();
    await child.page.reload();
    await child.page.getByText("竹橋修復完成！全隊一起過橋。").waitFor();
    assert.ok(
      await child.page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    );
  }
  await children[0].page.evaluate(() => localStorage.removeItem("camp-room"));
  await children[0].page.reload();
  await studentRoom.getByRole("button", { name: "進入房間" }).click();
  await children[0].page.getByText("竹橋修復完成！全隊一起過橋。").waitFor();
  await coachPage.locator("#dashboard-nav").click();
  await coachRoom.getByRole("button", { name: "管理房間" }).click();
  await coachPage.locator("[data-command=pause]").waitFor();
  await children[0].context.setOffline(true);
  await children[0].context.setOffline(false);
  await children[0].page.reload();
  await children[0].page.getByText("竹橋修復完成！全隊一起過橋。").waitFor();
  assert.deepEqual(errors, []);
  await children[0].page.evaluate(() => document.fonts.ready);
  assert.ok(
    await children[0].page.evaluate(() =>
      document.fonts.check('16px "Noto Sans TC Variable"', "太極集訓"),
    ),
  );
  await children[0].page.screenshot({
    path: "/tmp/taichi-multiplayer-mobile.png",
    fullPage: true,
  });
  coachPage.once("dialog", (dialog) => dialog.accept());
  await coachPage.locator("[data-command=end]").click();
  await coachPage.locator("#dashboard-nav").click();
  await coachRoom.getByText(/本場已結束/).waitFor();
  await coachPage.screenshot({
    path: "/tmp/taichi-room-dashboard.png",
    fullPage: true,
  });
  console.log(
    "PASS: three browsers, email login, owned/joined room dashboard, active/ended room re-entry, QR generation, room-code entry, team assignment, shared mission, concurrent draft preservation, approval, shared bridge, reload, reconnection and mobile width",
  );
} finally {
  await browser.close();
}
