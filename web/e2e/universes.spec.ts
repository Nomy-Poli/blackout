import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { expect, test } from '@playwright/test';

type Counts = Record<'Green' | 'Orange' | 'Red' | 'Inconclusive', number>;
declare const blackoutTest: {
  explore(r: object): Promise<{ run: number; counts: Counts; seconds: number }>;
};

const cli = path.resolve(__dirname, '../../src/Blackout.Cli/bin/Release/net10.0/blackout.dll');

/** The same exploration through the native CLI: "Green: 23  Orange: 3". */
function nativeCounts(scenario: string, protections: string, pairs: boolean): Counts {
  const out = execFileSync(
    'dotnet',
    [cli, 'explore', scenario, protections, '1', ...(pairs ? ['--pairs'] : [])],
    {
      encoding: 'utf8',
      maxBuffer: 1 << 28,
    },
  );
  const last = out.trim().split('\n').at(-1)!;
  const counts: Counts = { Green: 0, Orange: 0, Red: 0, Inconclusive: 0 };
  for (const m of last.matchAll(/(Green|Orange|Red|Inconclusive): (\d+)/g))
    counts[m[1] as keyof Counts] = Number(m[2]);
  return counts;
}

const sum = (c: Counts) => c.Green + c.Orange + c.Red + c.Inconclusive;

test.beforeEach(async ({ page }) => {
  await page.goto('./');
  await expect(page.getByTestId('now')).toBeVisible({ timeout: 60_000 });
});

test('the browser finds exactly what the native engine finds', async ({ page }) => {
  test.setTimeout(300_000);
  for (const [scenario, p, pairs] of [
    ['HappyCheckout', 'F', false],
    ['LastItem', '7', false],
    ['LostReply', '0', true],
  ] as const) {
    const browser = await page.evaluate((r) => blackoutTest.explore(r), {
      scenario,
      protections: parseInt(p, 16),
      seed: 1,
      pairs,
    });
    const native = nativeCounts(scenario, p, pairs);
    expect(browser.counts, `${scenario} ${p} pairs=${pairs}`).toEqual(native);
    expect(browser.run).toBe(sum(native));
  }
});

test('over a thousand universes: real count, smooth frames, no long freezes', async ({ page }) => {
  test.setTimeout(600_000);
  await page.evaluate(() => {
    const w = window as unknown as { longTasks: number[] };
    w.longTasks = [];
    new PerformanceObserver((l) =>
      l.getEntries().forEach((e) => w.longTasks.push(e.duration)),
    ).observe({
      type: 'longtask',
    });
  });
  const result = await page.evaluate(() =>
    blackoutTest.explore({ scenario: 'All', protections: 15, seed: 1, pairs: true }),
  );
  const native = ['HappyCheckout', 'LastItem', 'PaymentDeclined', 'LostReply']
    .map((s) => nativeCounts(s, 'F', true))
    .reduce((a, c) => ({
      Green: a.Green + c.Green,
      Orange: a.Orange + c.Orange,
      Red: a.Red + c.Red,
      Inconclusive: a.Inconclusive + c.Inconclusive,
    }));
  expect(result.counts).toEqual(native);
  expect(result.run).toBeGreaterThan(1000);
  await expect(page.getByTestId('universe-count')).toContainText(
    result.run.toLocaleString('en-US'),
  );

  await page.getByRole('button', { name: 'Universes', exact: true }).click();
  await page.waitForTimeout(2500);
  const fps = await page.evaluate(
    () =>
      new Promise<number>((resolve) => {
        let n = 0;
        const t = performance.now();
        const f = () => (
          ++n,
          performance.now() - t < 3000 ? requestAnimationFrame(f) : resolve(n / 3)
        );
        requestAnimationFrame(f);
      }),
  );
  const long = await page.evaluate(() => (window as unknown as { longTasks: number[] }).longTasks);
  console.log(
    `universes ${result.run} in ${result.seconds.toFixed(1)} s (${((1000 * result.seconds) / result.run).toFixed(1)} ms each), ` +
      `fps with the grid ${fps.toFixed(1)}, longest main-thread task while exploring ${Math.round(Math.max(0, ...long))} ms`,
  );
  await page.locator('canvas').screenshot({ path: 'test-results/shots/universes.png' });
  // Timing targets are measured on a real GPU; CI runners render in software and share their CPU.
  if (!process.env['CI']) {
    expect(fps).toBeGreaterThanOrEqual(30);
    expect(Math.max(0, ...long)).toBeLessThan(100);
  }
});

test('stopping keeps exactly what ran, and a universe can be replayed', async ({ page }) => {
  test.setTimeout(120_000);
  await page.getByLabel('Also crash a second time during recovery').check();
  await page.getByRole('button', { name: 'Show me every universe' }).click();
  await expect(page.getByTestId('universe-count')).toContainText(/\b[1-9]\d* universes run/);
  await page.waitForTimeout(1500);
  await page.getByRole('button', { name: 'Stop' }).click();
  await expect(page.getByTestId('universe-count')).toContainText('stopped early');
  const shown = Number(
    (await page.getByTestId('universe-count').locator('b').innerText()).replace(/,/g, ''),
  );
  const rows = await page.locator('table').first().locator('tbody tr').count();
  expect(rows).toBe(Math.min(100, shown));

  await page.getByLabel('Show').selectOption('Red');
  await page.locator('tbody tr').first().getByRole('button').click();
  await expect(page.getByTestId('power')).toContainText('No power');
  await page.getByRole('slider', { name: 'Time' }).evaluate((el: HTMLInputElement) => {
    el.value = el.max;
    el.dispatchEvent(new Event('input'));
  });
  await expect(page.getByTestId('verdict')).toContainText('Red');
});

test('Fix it recomputes the universes with the new protections', async ({ page }) => {
  test.setTimeout(180_000);
  await page.getByRole('button', { name: 'Show me every universe' }).click();
  await expect(page.getByTestId('universe-count')).not.toContainText('planned', {
    timeout: 60_000,
  });
  await expect(page.getByText(/^\s*✕\s*Red\s+[1-9]/)).toBeVisible();
  await page.getByRole('button', { name: 'Fix it' }).click();
  await expect(page.getByTestId('universe-count')).not.toContainText('planned', {
    timeout: 120_000,
  });
  await expect(page.locator('.counts .Red b')).toHaveText('0');
  await expect(page.getByRole('cell', { name: /Retry \+ Idempotency \+ Outbox/ })).toBeVisible();
});
