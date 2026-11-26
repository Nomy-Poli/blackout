import type { Scenario } from '../../engine/schema.generated';

/** Everything a link needs to reproduce a moment. No server and nothing personal: just the run's input and a time. */
export interface SharedRun {
  scenario: Scenario;
  protections: number;
  seed: number;
  crashPlan: string[];
  seq: number;
}

export const LINK_VERSION = 1;
const MAX_LENGTH = 1500;
const MAX_CRASHES = 4;
const SCENARIOS: readonly Scenario[] = [
  'HappyCheckout',
  'LastItem',
  'PaymentDeclined',
  'LostReply',
];
const POINT = /^[A-Za-z]{1,12}\/[a-z][a-z.-]{0,40}:(before|after|after-effect-before-ack)#\d{1,4}$/;

export function formatLink(run: SharedRun): string {
  const q = new URLSearchParams();
  q.set('v', String(LINK_VERSION));
  q.set('s', run.scenario);
  q.set('p', run.protections.toString(16));
  q.set('seed', String(run.seed));
  for (const c of run.crashPlan) q.append('c', c);
  q.set('t', String(run.seq));
  return '#' + q.toString();
}

export type ParsedLink =
  { ok: true; run: SharedRun } | { ok: false; reason: string } | { ok: 'empty' };

/** Reads a hash. Anything odd is refused as a whole, with a reason the page can show. */
export function parseLink(hash: string): ParsedLink {
  const raw = hash.startsWith('#') ? hash.slice(1) : hash;
  if (raw === '') return { ok: 'empty' };
  if (raw.length > MAX_LENGTH) return { ok: false, reason: 'the link is too long' };
  let q: URLSearchParams;
  try {
    q = new URLSearchParams(raw);
  } catch {
    return { ok: false, reason: 'the link is malformed' };
  }
  if (q.get('v') !== String(LINK_VERSION))
    return { ok: false, reason: 'the link is from another version' };
  const scenario = q.get('s') as Scenario;
  if (!SCENARIOS.includes(scenario)) return { ok: false, reason: 'unknown scenario' };
  const p = q.get('p') ?? '';
  const protections = /^[0-9a-f]$/i.test(p) ? parseInt(p, 16) : NaN;
  if (Number.isNaN(protections)) return { ok: false, reason: 'unknown protections' };
  const seed = Number(q.get('seed'));
  if (!Number.isSafeInteger(seed) || seed < 0 || seed > 2 ** 31)
    return { ok: false, reason: 'the seed is not valid' };
  const crashPlan = q.getAll('c');
  if (crashPlan.length > MAX_CRASHES || !crashPlan.every((c) => POINT.test(c))) {
    return { ok: false, reason: 'the crash points are not valid' };
  }
  const t = Number(q.get('t') ?? '0');
  if (!Number.isSafeInteger(t) || t < 0 || t > 100_000)
    return { ok: false, reason: 'the time is not valid' };
  return { ok: true, run: { scenario, protections, seed, crashPlan, seq: t } };
}
