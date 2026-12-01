import { devices, expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';

const problems: string[] = [];

async function open(page: Page, hash = ''): Promise<void> {
  problems.length = 0;
  page.on('console', (m) => m.type() === 'error' && problems.push(m.text()));
  page.on('pageerror', (e) => problems.push(e.message));
  await page.goto('about:blank');
  await page.goto('./' + hash);
  await expect(page.getByTestId('now')).toBeVisible({ timeout: 60_000 });
}

const slider = (page: Page) => page.getByRole('slider', { name: 'Time' });
const seekTo = (page: Page, seq: number | 'end') =>
  slider(page).evaluate((el: HTMLInputElement, s) => {
    el.value = s === 'end' ? el.max : String(s);
    el.dispatchEvent(new Event('input'));
  }, seq);

const { defaultBrowserType: _ignored, ...pixel } = devices['Pixel 7'];
test.use({ ...pixel, channel: process.env['PW_CHANNEL'] ?? 'msedge' });

test.afterEach(() => expect(problems).toEqual([]));

test('the whole story works with taps', async ({ page }) => {
  await open(page);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
    await page.evaluate(() => window.innerWidth),
  );
  await page.getByRole('button', { name: 'Pause' }).tap();
  await seekTo(page, 10);
  await page.getByRole('button', { name: /KILL POWER/ }).tap();
  await expect(page.getByTestId('power')).toContainText('No power');
  await page.getByRole('button', { name: 'Fix it' }).tap();
  // The new run starts playing once it has been computed.
  await expect(page.getByRole('button', { name: 'Pause' })).toBeVisible();
  await expect(page.getByTestId('power')).toContainText('Power on');
  await seekTo(page, 'end');
  await expect(page.getByTestId('verdict')).toContainText(/Green|Orange/);
  await page.screenshot({ path: 'test-results/shots/phone-story.png', fullPage: false });
});
