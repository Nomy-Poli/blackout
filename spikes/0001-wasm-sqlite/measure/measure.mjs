import { chromium } from 'playwright-core';
const b = await chromium.launch({ channel: process.env.CHANNEL ?? 'msedge' });
console.log('browser', b.version());
async function load(mbps, cpu) {
  const ctx = await b.newContext(), p = await ctx.newPage(), cdp = await ctx.newCDPSession(p), errs = [];
  p.on('console', m => m.type() === 'error' && errs.push(m.text())); p.on('pageerror', e => errs.push(String(e)));
  let bad = 0; p.on('response', r => r.status() >= 400 && bad++);
  const bytes = { n: 0 }; p.on('response', r => bytes.n += +(r.headers()['content-length'] ?? 0));
  await cdp.send('Network.enable');
  // NB: page-level throttling does not cover requests made by the worker; the server shapes traffic instead.
  if (cpu) await cdp.send('Emulation.setCPUThrottlingRate', { rate: cpu });
  await p.goto(`http://127.0.0.1:${mbps ? 4175 : 4174}/blackout/`);
  await p.waitForFunction(() => window.spike?.one || window.spike?.error, null, { timeout: 90000 });
  return { p, ctx, errs, bad, bytes: bytes.n, s: await p.evaluate(() => ({ firstPaint: spike.firstPaintMs, ready: spike.readyAtMs, boot: spike.ready?.bootMs, cold: spike.one?.wallMs, ok: spike.one?.ok, isolated: crossOriginIsolated, err: spike.error })) };
}
const med = a => a.sort((x, y) => x - y)[a.length >> 1];
for (const mbps of [0, 20]) {
  const rs = [];
  for (let i = 0; i < 5; i++) { const r = await load(mbps); rs.push(r); await r.ctx.close(); }
  console.log(mbps ? mbps + 'Mbps' : 'local', JSON.stringify({ ok: rs.every(r => r.s.ok), errs: rs.flatMap(r => r.errs), bad: rs.reduce((a, r) => a + r.bad, 0), firstPaint: med(rs.map(r => r.s.firstPaint)), ready: med(rs.map(r => r.s.ready)), boot: med(rs.map(r => r.s.boot)), coldRun: med(rs.map(r => r.s.cold)), readyPlusCold: med(rs.map(r => r.s.ready + r.s.cold)), isolated: rs[0].s.isolated, bytes: rs[0].bytes }));
}
const { p, errs } = await load(0);
for (let i = 1; i <= 5; i++) {
  await p.evaluate(() => { spike.many = null; document.getElementById('many').click(); });
  await p.waitForFunction(() => spike.many || spike.error, null, { timeout: 120000 });
  console.log('batch', i, JSON.stringify(await p.evaluate(() => spike.many ?? spike.error)));
}
console.log('errors', errs); await b.close();
