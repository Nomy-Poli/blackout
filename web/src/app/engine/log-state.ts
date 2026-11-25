import type { Row, RowChange, SimEvent } from './schema.generated';

/** What the world looked like after an event. Mirrors LogState.cs; an e2e test compares both at every event. */
export interface LogState {
  readonly lastSeq: number;
  readonly appIsUp: boolean;
  readonly durable: ReadonlyMap<string, Row>;
  readonly uncommitted: ReadonlyMap<string, readonly RowChange[]>;
  readonly inMemory: ReadonlyMap<string, readonly RowChange[]>;
  readonly charges: readonly number[];
  readonly emails: readonly number[];
}

export const EMPTY_STATE: LogState = {
  lastSeq: -1,
  appIsUp: true,
  durable: new Map(),
  uncommitted: new Map(),
  inMemory: new Map(),
  charges: [],
  emails: [],
};

const without = <T>(map: ReadonlyMap<string, T>, key: string) => {
  const copy = new Map(map);
  copy.delete(key);
  return copy;
};
const withKey = <T>(map: ReadonlyMap<string, T>, key: string, value: T) =>
  new Map(map).set(key, value);

function applyRows(
  durable: ReadonlyMap<string, Row>,
  rows: readonly RowChange[],
): Map<string, Row> {
  const copy = new Map(durable);
  for (const r of rows) {
    const key = `${r.table}/${r.key}`;
    if (r.after === null) copy.delete(key);
    else copy.set(key, r.after);
  }
  return copy;
}

/** Pure: never mutates its input, so any state can be kept as a keyframe. */
export function apply(s: LogState, e: SimEvent): LogState {
  const next = { ...s, lastSeq: e.seq };
  const scope = e.correlationId ?? '';
  const tx = e.payload?.['tx'] as string | undefined;
  const rows = e.dbDelta ?? [];
  switch (e.type) {
    case 'db.memory':
      return { ...next, inMemory: withKey(s.inMemory, scope, rows) };
    case 'db.rows': {
      const inMemory = without(s.inMemory, scope);
      return tx === undefined
        ? { ...next, inMemory, durable: applyRows(s.durable, rows) }
        : {
            ...next,
            inMemory,
            uncommitted: withKey(s.uncommitted, tx, [...(s.uncommitted.get(tx) ?? []), ...rows]),
          };
    }
    case 'tx.begin':
      return { ...next, uncommitted: withKey<readonly RowChange[]>(s.uncommitted, tx!, []) };
    case 'tx.committed':
      return {
        ...next,
        durable: applyRows(s.durable, s.uncommitted.get(tx!) ?? []),
        uncommitted: without(s.uncommitted, tx!),
      };
    case 'tx.rolledback':
      return {
        ...next,
        uncommitted: without(s.uncommitted, tx!),
        inMemory: without(s.inMemory, scope),
      };
    case 'payment.charged':
      return { ...next, charges: [...s.charges, e.payload!['chargeId'] as number] };
    case 'mail.sent':
      return { ...next, emails: [...s.emails, e.payload!['emailId'] as number] };
    case 'app.crash':
      return { ...next, appIsUp: false, uncommitted: new Map(), inMemory: new Map() };
    case 'app.restart':
      return { ...next, appIsUp: true };
    default:
      return next;
  }
}

/** Jumps to any event through keyframes instead of replaying from the start. */
export class LogPlayer {
  private static readonly KEYFRAME_EVERY = 32;
  private readonly keyframes: LogState[] = [];

  constructor(readonly events: readonly SimEvent[]) {
    let s = EMPTY_STATE;
    events.forEach((e, i) => {
      s = apply(s, e);
      if ((i + 1) % LogPlayer.KEYFRAME_EVERY === 0) this.keyframes.push(s);
    });
  }

  at(seq: number): LogState {
    const last = Math.min(seq, this.events.length - 1);
    const frames = Math.floor((last + 1) / LogPlayer.KEYFRAME_EVERY);
    let s = frames > 0 ? this.keyframes[frames - 1] : EMPTY_STATE;
    for (let i = frames * LogPlayer.KEYFRAME_EVERY; i <= last; i++) s = apply(s, this.events[i]);
    return s;
  }
}

const ordinal = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const sorted = <T>(map: ReadonlyMap<string, T>) => [...map].sort(([a], [b]) => ordinal(a, b));

/** Same canonical text as LogState.Describe in C#. */
export function describe(s: LogState): string {
  const up = s.appIsUp ? 'True' : 'False';
  const numbers = (n: readonly number[]) => [...n].sort((a, b) => a - b).join(',');
  const change =
    (kind: string) =>
    ([key, rows]: [string, readonly RowChange[]]) =>
      rows.map(
        (r) =>
          `${kind} ${key} ${r.table}/${r.key} ${r.after === null ? '' : JSON.stringify(r.after)}`,
      );
  return [
    `up=${up} charges=${numbers(s.charges)} emails=${numbers(s.emails)}`,
    ...sorted(s.durable).map(([k, v]) => `durable ${k} ${JSON.stringify(v)}`),
    ...sorted(s.uncommitted).flatMap(change('tx')),
    ...sorted(s.inMemory).flatMap(change('memory')),
  ].join('\n');
}
