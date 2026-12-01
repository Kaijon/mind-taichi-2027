import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';

const base = process.env.TAICHI_TEST_BASE_URL || 'http://127.0.0.1:4173';
const browser = await chromium.launch({ channel: 'chromium', headless: true });
try {
  for (const scenario of ['success', 'rate-limit', 'timeout']) {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    if (scenario === 'timeout') await page.clock.install();
    let release;
    let requested = false;
    await page.route('**/auth/v1/otp*', async route => {
      requested = true;
      if (scenario !== 'rate-limit') await new Promise(resolve => { release = resolve; });
      await route.fulfill({
        status: scenario === 'rate-limit' ? 429 : 200,
        contentType: 'application/json',
        headers: { 'x-supabase-api-version': '2024-01-01' },
        body: scenario === 'rate-limit'
          ? JSON.stringify({ code: 'over_email_send_rate_limit', msg: 'Email rate limit exceeded' })
          : '{}',
      });
    });
    await page.goto(base + '/multiplayer/dashboard/', { waitUntil: 'domcontentloaded' });
    await page.getByText('尚未登入教練帳號', { exact: true }).waitFor();
    await page.locator('#coach-login-panel summary').click();
    await page.locator('#email input').fill('kaijon0125@gmail.com');
    await page.locator('#email button').click();
    const feedback = page.locator('#coach-auth-feedback');
    await feedback.waitFor({ state: 'visible' });
    if (scenario !== 'rate-limit') {
      assert.match(await feedback.textContent(), /正在寄送登入郵件/);
      assert.equal(await page.locator('#email button').isDisabled(), true);
      while (!requested) await page.waitForTimeout(20);
    }
    if (scenario === 'timeout') {
      await page.clock.fastForward(21000);
      await page.waitForFunction(() => document.querySelector('#coach-auth-feedback').dataset.state === 'error');
      assert.match(await feedback.textContent(), /連線逾時/);
      release();
    } else if (scenario === 'success') {
      release();
      await page.waitForFunction(() => document.querySelector('#coach-auth-feedback').dataset.state === 'success');
      assert.match(await feedback.textContent(), /kaijon0125@gmail.com/);
      assert.match(await feedback.textContent(), /尚不代表已登入/);
    } else {
      await page.waitForFunction(() => document.querySelector('#coach-auth-feedback').dataset.state === 'error');
      assert.match(await feedback.textContent(), /次數已達限制/);
    }
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    assert.equal(await feedback.isVisible(), true);
    await page.waitForFunction(() => !document.querySelector('#email button').disabled);
    assert.equal(await page.locator('#email button').textContent(), '寄送登入郵件');
    assert.equal(await page.locator('#message').textContent(), '');
    assert.equal(await feedback.evaluate(el => el.closest('form')?.id), 'email');
    const placement = await page.evaluate(() => {
      const button = document.querySelector('#email button').getBoundingClientRect();
      const notice = document.querySelector('#coach-auth-feedback').getBoundingClientRect();
      return notice.top >= button.bottom && notice.top - button.bottom < 80;
    });
    assert.equal(placement, true, 'Feedback should be directly below the email form');
    await page.close();
  }
  console.log('PASS: immediate send feedback, success, email rate limit, timeout, button recovery and mobile placement; OTP requests intercepted, no outbound email');
} finally { await browser.close(); }
