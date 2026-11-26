import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';

const problems: string[] = [];

async function open(page: Page, hash = ''): Promise<void> {
  problems.length = 0;
  page.on('console', (m) => m.type() === 'error' && problems.push(m.text()));
  page.on('pageerror', (e) => problems.push(e.message));
  // A hash-only change does not reload the page, so start from a blank one.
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

test.afterEach(() => expect(problems).toEqual([]));

test('a shared link opens the exact same moment', async ({ page, context }) => {
  await open(page);
  await page.getByLabel('Transaction').check();
  await page.getByLabel('Exact crash point').selectOption('A/charge:after-effect-before-ack#1');
  await expect(page.getByTestId('power')).toContainText('No power');
  await seekTo(page, 15);
  const now = await page.getByTestId('now').innerText();
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.getByRole('button', { name: 'Share this moment' }).click();
  await expect(page.getByText('Link copied')).toBeVisible();
  const url = await page.evaluate(() => navigator.clipboard.readText());
  expect(url).toContain('#v=1');
  expect(url.length).toBeLessThan(400);

  const other = await context.newPage();
  await open(other, url.slice(url.indexOf('#')));
  await expect(other.getByTestId('now')).toHaveText(now);
  await expect(other.getByLabel('Transaction')).toBeChecked();
});

test('a broken link is refused politely', async ({ page }) => {
  await open(page, '#v=1&s=Nope&p=1&seed=1&t=3');
  await expect(page.getByText('That link could not be opened (unknown scenario)')).toBeVisible();
  await open(page, '#v=1&s=HappyCheckout&p=1&seed=1&c=%3Cscript%3E&t=3');
  await expect(page.getByText('crash points are not valid')).toBeVisible();
});

test('the inspector shows the C# line, the SQL and the rows of the step', async ({ page }) => {
  await open(page);
  await page.getByRole('button', { name: 'Pause' }).click();
  const events = await page.evaluate(async () => {
    const t = (
      globalThis as unknown as {
        blackoutTest: { run(r: object): Promise<{ report: { events: { type: string }[] } }> };
      }
    ).blackoutTest;
    const { report } = await t.run({
      scenario: 'HappyCheckout',
      protections: 0,
      seed: 1,
      crashPlan: [],
    });
    return report.events.map((e) => e.type);
  });
  await seekTo(page, events.indexOf('db.rows', 1));
  await expect(page.getByTestId('inspector-event')).toContainText('db.rows');
  await expect(page.getByTestId('inspector-code')).toContainText('SaveAsync');
  await expect(page.locator('.line.hit')).toHaveCount(1);
  await expect(page.locator('.line.hit')).toContainText('await');
  await expect(page.getByTestId('inspector-sql').first()).toContainText('UPDATE "Products"');
  await expect(page.locator('.rows tr.changed', { hasText: 'Stock' })).not.toHaveCount(0);
});

test('clicking the bank in 3D jumps to what the bank did', async ({ page }) => {
  await open(page);
  await seekTo(page, 'end');
  await page.getByRole('button', { name: 'Bank', exact: true }).click();
  await page.waitForTimeout(2200);
  const box = (await page.locator('canvas').boundingBox())!;
  // The bank camera frames the bank sign in the middle of the view.
  await page.mouse.click(box.x + box.width * 0.5, box.y + box.height * 0.4);
  await expect(page.getByTestId('inspector-event')).toContainText('payment.charged');
});

test('everything works from the keyboard', async ({ page }) => {
  await open(page);
  await page.locator('h1').click();
  await page.keyboard.press(' ');
  await expect(page.getByRole('button', { name: 'Play' })).toBeVisible();
  const before = await page.getByTestId('now').innerText();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByTestId('now')).not.toHaveText(before);
  await page.keyboard.press('k');
  await expect(page.getByTestId('power')).toContainText('No power');
  await page.keyboard.press('r');
  await expect(page.getByTestId('power')).toContainText('Power on');
  // Tab reaches the controls, and focus is visible.
  await page.keyboard.press('Tab');
  const outline = await page.evaluate(() => getComputedStyle(document.activeElement!).outlineStyle);
  expect(outline).not.toBe('none');
});

test('2D only shows the same run in panels', async ({ page }) => {
  await open(page);
  await page.getByRole('button', { name: '2D only' }).click();
  await expect(page.locator('canvas')).toHaveCount(0);
  await expect(page.getByText('In an open transaction')).toBeVisible();
  await seekTo(page, 'end');
  await expect(page.getByTestId('verdict')).toContainText('Green');
});

test('reduced motion: no pulse, no flights, same verdicts', async ({ browser }) => {
  const context = await browser.newContext({ reducedMotion: 'reduce' });
  const page = await context.newPage();
  await open(page);
  const animation = await page
    .locator('.kill')
    .evaluate((el) => getComputedStyle(el).animationName);
  expect(animation).toBe('none');
  await page.getByLabel('Transaction').check();
  await page.getByLabel('Exact crash point').selectOption('A/charge:after-effect-before-ack#1');
  await expect(page.getByTestId('power')).toContainText('No power');
  await seekTo(page, 'end');
  await expect(page.getByTestId('verdict')).toContainText('Red');
  await context.close();
});

test('tips can be dismissed and never come back', async ({ page }) => {
  await open(page);
  await expect(page.getByRole('note')).toContainText('KILL POWER');
  await page.getByRole('button', { name: 'Dismiss tip' }).click();
  await expect(page.getByRole('note')).toHaveCount(0);
  await page.keyboard.press('k');
  await expect(page.getByRole('note')).toHaveCount(0);
});

test('no serious accessibility problems', async ({ page }) => {
  await open(page);
  await page.getByRole('button', { name: 'Pause' }).click();
  await seekTo(page, 'end');
  const results = await new AxeBuilder({ page }).analyze();
  const serious = results.violations.filter(
    (v) => v.impact === 'serious' || v.impact === 'critical',
  );
  expect(serious.map((v) => `${v.id}: ${v.nodes.length} × ${v.help}`)).toEqual([]);
});
