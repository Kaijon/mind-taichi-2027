import assert from "node:assert/strict";
import { chromium } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";
import { getTestSettings } from "./settings.mjs";

const settings = getTestSettings();
const browser = await chromium.launch({ channel: "chromium", headless: true });
const failedURL =
  settings.BASE_URL +
  "/multiplayer/#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired&sb=";
try {
  const page = await browser.newPage();
  let emailsSent = 0;
  page.on("request", (request) => {
    if (
      request.method() === "POST" &&
      new URL(request.url()).pathname === "/auth/v1/otp"
    )
      emailsSent++;
  });
  await page.goto(failedURL, { waitUntil: "domcontentloaded" });
  await page.getByRole("heading", { name: "這次登入連結已失效" }).waitFor();
  await page.getByText("尚未登入教練帳號", { exact: true }).waitFor();
  assert.equal(await page.locator("#create").isHidden(), true);
  assert.equal(new URL(page.url()).hash, "");
  await page.locator("#retry-login").click();
  assert.equal(
    await page
      .locator("#email input")
      .evaluate((input) => input === document.activeElement),
    true,
  );
  assert.equal(
    emailsSent,
    0,
    "Recovery must wait for the user to submit their email",
  );

  const admin = createClient(settings.API_URL, settings.SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const email = "auth-feedback-" + Date.now() + "@example.com";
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
  try {
    await page.goto(link.data.properties.action_link, {
      waitUntil: "domcontentloaded",
      timeout: 45000,
    });
  } catch {
    throw new Error("Test login callback navigation failed");
  }
  await page.getByText("教練已登入 · " + email, { exact: true }).waitFor();
  assert.equal(await page.locator("#auth-notice").isHidden(), true);
  await page.goto(failedURL, { waitUntil: "domcontentloaded" });
  await page.getByRole("heading", { name: "這次登入連結已失效" }).waitFor();
  await page.getByText("教練已登入 · " + email, { exact: true }).waitFor();
  assert.equal(await page.locator("#retry-login").isHidden(), true);
  assert.equal(await page.locator("#create").isVisible(), true);
  assert.match(
    await page.locator("#auth-notice-text").textContent(),
    /目前仍已登入/,
  );
  assert.equal(emailsSent, 0);
  console.log(
    "PASS: expired-link feedback, logged-out state, explicit retry, successful-login state, existing session preserved and no outbound email",
  );
} finally {
  await browser.close();
}
