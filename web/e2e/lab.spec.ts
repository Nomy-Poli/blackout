import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';

type Hooks = {
  engineStates(r: object): Promise<string[]>;
  uiStates(r: object): Promise<string[]>;
  run(r: object): Promise<{ ms: number; report: { verdict: string; points: { id: string }[] } }>;
};
declare const blackoutTest: Hooks;

const problems: string[] = [];
test.beforeEach(async ({ page }) => {
  problems.length = 0;
  page.on('console', (m) => m.type() === 'error' && problems.push(m.text()));
  page.on('pageerror', (e) => problems.push(e.message));
  page.on('response', (r) => r.status() >= 400 && problems.push(`${r.status()} ${r.url()}`));
  await page.goto('./');
  await expect(page.getByTestId('now')).toBeVisible({ timeout: 60_000 });
});
test.afterEach(() => expect(problems).toEqual([]));

const seekTo = async (page: Page, seq: number | 'end') =>
  page.getByRole('slider', { name: 'Time' }).evaluate((el: HTMLInputElement, s) => {
    el.value = s === 'end' ? el.max : String(s);
    el.dispatchEvent(new Event('input'));
  }, seq);

test('a calm run is green', async ({ page }) => {
  await seekTo(page, 'end');
  await expect(page.getByTestId('verdict')).toContainText('Green');
  await page.screenshot({ path: 'test-results/shots/calm.png', fullPage: true });
});

test('killing the power after the charge loses the money, fixing it does not', async ({ page }) => {
  await page.getByLabel('Transaction').check();
  await expect(page.getByTestId('now')).toContainText(/\d+\/\d+/);
  await page.getByLabel('Exact crash point').selectOption('A/charge:after-effect-before-ack#1');
  await expect(page.getByTestId('power')).toContainText('No power');
  await expect(page.getByTestId('charges')).toHaveText('1 charged');
  await page.screenshot({ path: 'test-results/shots/dark.png', fullPage: true });
  await seekTo(page, 'end');
  await expect(page.getByTestId('verdict')).toContainText('Red');
  await expect(page.getByText('$450 charged. No order.')).toBeVisible();
  await page.screenshot({ path: 'test-results/shots/red.png', fullPage: true });

  await page.getByRole('button', { name: /Rewind/ }).click();
  await expect(page.getByText('Power on')).toBeVisible();
  await page.getByRole('button', { name: 'Fix it' }).click();
  await page
    .getByLabel('Exact crash point')
    .selectOption('worker/charge:after-effect-before-ack#1');
  await expect(page.getByTestId('power')).toContainText('No power');
  await seekTo(page, 'end');
  await expect(page.getByTestId('verdict')).toContainText('Green');
});

test('the K key cuts the power right where the playhead is', async ({ page }) => {
  await page.getByRole('button', { name: 'Pause' }).click();
  await seekTo(page, 12);
  await page.locator('body').press('k');
  await expect(page.getByTestId('power')).toContainText('No power');
});

test('the TypeScript reducer equals the C# one at every event', async ({ page }) => {
  for (const request of [
    { scenario: 'HappyCheckout', protections: 1, seed: 1, crashPlan: ['A/charge:after#1'] },
    { scenario: 'LastItem', protections: 7, seed: 3, crashPlan: ['A/charge:after#1'] },
    {
      scenario: 'LostReply',
      protections: 15,
      seed: 2,
      crashPlan: ['worker/email:after-effect-before-ack#1'],
    },
    { scenario: 'PaymentDeclined', protections: 0, seed: 1, crashPlan: [] },
  ]) {
    const [cs, ts] = await page.evaluate(
      async (r) => [await blackoutTest.engineStates(r), await blackoutTest.uiStates(r)],
      request,
    );
    expect(cs.length).toBeGreaterThan(20);
    expect(ts).toEqual(cs);
  }
});

test('every configuration runs in the trimmed build', async ({ page }) => {
  test.setTimeout(240_000);
  const result = await page.evaluate(async () => {
    const times: number[] = [];
    const verdicts: string[] = [];
    for (const scenario of ['HappyCheckout', 'LastItem', 'PaymentDeclined', 'LostReply']) {
      for (let protections = 0; protections < 16; protections++) {
        const r = await blackoutTest.run({ scenario, protections, seed: 1, crashPlan: [] });
        times.push(r.ms);
        verdicts.push(r.report.verdict);
        const p = r.report.points[Math.floor(r.report.points.length / 2)].id;
        const crashed = await blackoutTest.run({ scenario, protections, seed: 1, crashPlan: [p] });
        times.push(crashed.ms);
        verdicts.push(crashed.report.verdict);
      }
    }
    times.sort((a, b) => a - b);
    return {
      verdicts,
      median: times[times.length >> 1],
      p95: times[Math.floor(times.length * 0.95)],
      max: times.at(-1),
    };
  });
  console.log(
    `warm runs in the browser: median ${result.median} ms, p95 ${result.p95} ms, max ${result.max} ms`,
  );
  expect(result.verdicts).toHaveLength(128);
  expect(result.verdicts).not.toContain('Inconclusive');
});

test('the camera can fly around the street', async ({ page }) => {
  await page.getByRole('button', { name: 'Drone' }).click();
  await page.waitForTimeout(2200);
  await page.locator('canvas').screenshot({ path: 'test-results/shots/drone.png' });
  await page.getByRole('button', { name: 'Bank' }).click();
  await page.waitForTimeout(2200);
  await page.locator('canvas').screenshot({ path: 'test-results/shots/bank.png' });
});

test('fits a 360px phone', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
  await page.screenshot({ path: 'test-results/shots/phone.png', fullPage: true });
});
