import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  effect,
  inject,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { StreetView } from './street-view';
import { SceneSync } from './scene-sync';
import { formatLink, parseLink } from './share-link';
import { Inspector } from '../inspector/inspector';
import { HowItWorks } from './how-it-works';
import { UniversesPanel } from '../universes/universes-panel';
import { UniversesStore } from '../universes/universes-store';
import type { ExploreRequest } from '../../engine/explorer';
import { EngineClient } from '../../engine/engine-client';
import { EMPTY_STATE, LogPlayer, describe } from '../../engine/log-state';
import { PROTECTION } from '../../engine/schema.generated';
import type {
  RowChange,
  RunReport,
  RunRequest,
  Scenario,
  SimEvent,
} from '../../engine/schema.generated';
import type { SceneState } from '../../scene/street-scene';

/** How long the playhead rests on an event, so the important ones can be seen happening. */
/**
 * A short beat after each event. With the 3D street, playback also waits until the people and the coin
 * have finished moving (SceneSync), so the walks set the pace instead of fixed guesses.
 */
const DWELL_MS: Partial<Record<string, number>> = {
  'request.sent': 500,
  'client.reply': 1400,
  'client.noreply': 1500,
  'client.retry': 700,
  'payment.charged': 500,
  'payment.deduplicated': 1300,
  'payment.declined': 1300,
  'payment.replylost': 1400,
  'mail.sent': 600,
  'app.crash': 2400,
  'app.restart': 800,
  'tx.committed': 700,
  'tx.rolledback': 900,
  'db.rows': 350,
  'db.memory': 400,
};
const STEP_MS = 90;
/** The longest a single step may wait for the street. */
const MAX_WAIT_MS = 12_000;

const VERDICTS = {
  Green: { icon: '✓', text: 'Everything adds up' },
  Orange: { icon: '!', text: 'Money is safe, a customer would notice' },
  Red: { icon: '✕', text: 'A rule was broken' },
  Inconclusive: { icon: '?', text: 'Could not be decided' },
} as const;

const SCENARIOS: readonly { id: Scenario; name: string }[] = [
  { id: 'HappyCheckout', name: 'Happy checkout' },
  { id: 'LastItem', name: 'Last item, two clients' },
  { id: 'PaymentDeclined', name: 'Payment declined' },
  { id: 'LostReply', name: 'Lost payment reply' },
];

const isMark = (e: SimEvent) =>
  e.type !== 'db.sql' && e.type !== 'db.memory' && e.type !== 'step.reached';

@Component({
  selector: 'bl-lab',
  templateUrl: './lab.html',
  styleUrl: './lab.css',
  imports: [StreetView, UniversesPanel, Inspector, HowItWorks],
  providers: [UniversesStore, SceneSync],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '(document:keydown)': 'onKey($event)' },
})
export class Lab {
  protected readonly engine = inject(EngineClient);
  protected readonly scenarios = SCENARIOS;
  protected readonly switches = [
    {
      bit: PROTECTION.Transaction,
      name: 'Transaction',
      hint: 'Stock and order succeed or fail together',
    },
    { bit: PROTECTION.Retry, name: 'Retry', hint: 'The client asks again when nobody answers' },
    { bit: PROTECTION.Idempotency, name: 'Idempotency key', hint: 'The same intent is recognised' },
    {
      bit: PROTECTION.Outbox,
      name: 'Outbox',
      hint: 'Accept durably, work later. Always uses its own transaction',
    },
  ];

  protected readonly scenario = signal<Scenario>('HappyCheckout');
  protected readonly protections = signal(0);
  protected readonly crashPlan = signal<readonly string[]>([]);
  protected readonly report = signal<RunReport | undefined>(undefined);
  protected readonly ms = signal(0);
  protected readonly seq = signal(0);
  protected readonly playing = signal(false);
  protected readonly error = signal('');
  protected readonly seed = signal(1);
  protected readonly notice = signal('');
  /** Plain panels instead of the 3D street: for a weak device, or by choice. */
  protected readonly flat = signal(typeof WebGL2RenderingContext === 'undefined');
  /** Three short tips at most, one at a time; any of them can be dismissed, and acting moves on. */
  protected readonly hintStep = signal(0);
  private readonly hints = [
    'Watch the order travel, then press KILL POWER while it is on its way.',
    'Drag the timeline back or press Rewind: the street is rebuilt from the log.',
    'Press Fix it, then “Show me every universe” below.',
  ];
  protected readonly hint = computed(() => this.hints[this.hintStep()]);

  protected dismissHint(): void {
    this.hintStep.set(this.hints.length);
  }

  private advanceHint(from: number): void {
    if (this.hintStep() === from) this.hintStep.set(from + 1);
  }

  private readonly player = computed(() => new LogPlayer(this.report()?.events ?? []));
  protected readonly last = computed(() => Math.max(0, this.player().events.length - 1));
  protected readonly event = computed<SimEvent | undefined>(() => this.player().events[this.seq()]);
  protected readonly state = computed(() =>
    this.report() ? this.player().at(this.seq()) : EMPTY_STATE,
  );
  protected readonly marks = computed(() => this.player().events.filter(isMark));
  protected readonly durable = computed(() =>
    [...this.state().durable].sort(([a], [b]) => (a < b ? -1 : 1)),
  );
  protected readonly pendingRows = computed(() => [...this.state().uncommitted.values()].flat());
  protected readonly memoryRows = computed(() => [...this.state().inMemory.values()].flat());
  protected readonly atEnd = computed(() => !!this.report() && this.seq() >= this.last());
  protected readonly verdict = computed(() => {
    const r = this.report();
    return r
      ? { name: r.verdict, ...VERDICTS[r.verdict], findings: [...r.violations, ...r.defects] }
      : undefined;
  });
  protected readonly crashSeq = computed(
    () => this.report()?.events.find((e) => e.type === 'app.crash')?.seq,
  );
  protected readonly sceneState = computed<SceneState>(() => {
    const s = this.state();
    const e = this.event();
    const v = this.atEnd() ? this.verdict() : undefined;
    const rows = (changes: readonly RowChange[]) =>
      changes.map((r) => ({ table: r.table, key: r.key, row: r.after }));
    return {
      power: s.appIsUp,
      charges: s.charges.length,
      emails: s.emails.length,
      story: {
        seq: this.seq(),
        event: e && {
          type: e.type,
          actor: e.actor,
          correlationId: e.correlationId,
          payload: e.payload,
        },
        durable: [...s.durable].map(([k, row]) => ({
          table: k.split('/')[0],
          key: k.split('/')[1],
          row,
        })),
        uncommitted: rows([...s.uncommitted.values()].flat()),
        memory: rows([...s.inMemory.values()].flat()),
        charges: s.charges.length,
        verdict: v && { name: v.name, message: v.findings[0]?.message ?? v.text },
        history: this.player()
          .events.slice(0, this.seq() + 1)
          .map((x) => ({
            type: x.type,
            actor: x.actor,
            correlationId: x.correlationId,
            payload: x.payload,
            rows: x.dbDelta?.map((r) => r.table),
          })),
      },
    };
  });
  protected readonly canKill = computed(
    () => this.nextPoint() !== undefined && this.state().appIsUp,
  );
  protected readonly percent = computed(() => {
    const s = this.engine.status();
    return s.state === 'loading' && s.total > 0 ? Math.round((100 * s.loaded) / s.total) : 0;
  });

  private timer: ReturnType<typeof setTimeout> | undefined;
  private generation = 0;

  private readonly universes = inject(UniversesStore);
  private readonly sync = inject(SceneSync);
  private readonly panel = viewChild(UniversesPanel);

  constructor() {
    // Picking a universe replays it here, stopped at its crash.
    effect(() => {
      const open = this.universes.openPlan();
      if (!open) return;
      untracked(() => {
        this.scenario.set(open.scenario);
        this.crashPlan.set(open.plan);
        void this.rerun({ play: false, to: 'crash' });
      });
    });
    // A shared link decides the first run.
    const link = parseLink(location.hash);
    let first: { play: boolean; at?: number } = { play: true };
    if (link.ok === true) {
      this.scenario.set(link.run.scenario);
      this.protections.set(link.run.protections);
      this.seed.set(link.run.seed);
      this.crashPlan.set(link.run.crashPlan);
      first = { play: false, at: link.run.seq };
    } else if (link.ok === false) {
      this.notice.set(
        `That link could not be opened (${link.reason}). Showing the default run instead.`,
      );
    }
    effect(() => {
      if (this.engine.status().state === 'ready') untracked(() => void this.rerun(first));
    });
    // The address bar always holds a link to what is on screen. Updated when time stops, not on every frame.
    effect(() => {
      if (this.playing() || !this.report()) return;
      const hash = formatLink({
        scenario: this.scenario(),
        protections: this.protections(),
        seed: this.seed(),
        crashPlan: [...this.crashPlan()],
        seq: this.seq(),
      });
      if (location.hash !== hash) history.replaceState(null, '', hash);
    });
    inject(DestroyRef).onDestroy(() => this.pause());
    // The e2e suite compares this reducer with the C# one through these hooks.
    Object.assign(globalThis, {
      blackoutTest: {
        engineStates: (r: RunRequest) => this.engine.describeStates(r),
        uiStates: async (r: RunRequest) => {
          const { report } = await this.engine.run(r);
          const player = new LogPlayer(report.events);
          return report.events.map((e) => describe(player.at(e.seq)));
        },
        run: async (r: RunRequest) => this.engine.run(r),
        explore: async (r: ExploreRequest) => {
          await this.universes.start(r, 'test');
          return {
            run: this.universes.results().length,
            counts: this.universes.counts(),
            seconds: this.universes.seconds(),
          };
        },
      },
    });
  }

  /** A click on the bank, the shop or the vault jumps to what that place last did. */
  protected inspect(place: string): void {
    const types: Record<string, readonly string[]> = {
      bank: ['payment.charged', 'payment.deduplicated', 'payment.declined', 'payment.replylost'],
      market: ['request.received', 'db.memory', 'client.reply'],
      vault: ['db.rows', 'tx.begin', 'tx.committed', 'tx.rolledback'],
    };
    const wanted = types[place];
    const events = this.player().events;
    if (!wanted) return;
    const before = events.filter((e) => e.seq <= this.seq() && wanted.includes(e.type)).at(-1);
    const target = before ?? events.find((e) => wanted.includes(e.type));
    this.notice.set(target ? '' : `Nothing happened at the ${place} in this run.`);
    if (target) this.seek(target.seq);
  }

  protected async share(): Promise<void> {
    this.pause();
    const url =
      location.href.split('#')[0] +
      formatLink({
        scenario: this.scenario(),
        protections: this.protections(),
        seed: this.seed(),
        crashPlan: [...this.crashPlan()],
        seq: this.seq(),
      });
    try {
      await navigator.clipboard.writeText(url);
      this.notice.set('Link copied. It opens this exact moment.');
    } catch {
      this.notice.set(`Copy this link: ${url}`);
    }
  }

  protected chooseSeed(value: string): void {
    const n = Number(value);
    if (!Number.isSafeInteger(n) || n < 0 || n > 2 ** 31) return;
    this.seed.set(n);
    this.crashPlan.set([]);
    void this.rerun({ play: true });
    this.reexplore();
  }

  protected chooseScenario(value: string): void {
    this.scenario.set(value as Scenario);
    this.crashPlan.set([]);
    void this.rerun({ play: true });
    this.reexplore();
  }

  protected toggle(bit: number): void {
    this.protections.update((p) => p ^ bit);
    this.crashPlan.set([]);
    void this.rerun({ play: true });
    this.reexplore();
  }

  protected choosePoint(id: string): void {
    this.crashPlan.set(id ? [id] : []);
    void this.rerun({ play: false, to: 'crash' });
  }

  /** Cuts the power at the next point where that can happen. The run up to here is identical, so time does not jump. */
  protected async kill(): Promise<void> {
    const point = this.nextPoint();
    if (!point) return;
    this.advanceHint(0);
    const at = this.seq();
    this.crashPlan.update((plan) => [...plan.slice(0, this.crashesSoFar(at)), point]);
    await this.rerun({ play: true, from: at });
  }

  protected fixIt(): void {
    this.advanceHint(2);
    this.protections.set(PROTECTION.Retry | PROTECTION.Idempotency | PROTECTION.Outbox);
    this.crashPlan.set([]);
    void this.rerun({ play: true });
    this.reexplore();
  }

  protected rewind(): void {
    this.advanceHint(1);
    this.pause();
    this.seq.set(Math.max(0, (this.crashSeq() ?? 0) - 1));
  }

  protected seek(seq: number): void {
    this.pause();
    this.seq.set(Math.min(this.last(), Math.max(0, seq)));
  }

  protected playPause(): void {
    if (this.playing()) this.pause();
    else this.play();
  }

  protected isOn(bit: number): boolean {
    return (this.protections() & bit) !== 0;
  }

  protected title(e: SimEvent): string {
    return `${e.actor}: ${e.type}`;
  }

  protected row(value: object | null): string {
    return value
      ? Object.entries(value)
          .map(([k, v]) => `${k} ${v}`)
          .join(' · ')
      : 'deleted';
  }

  protected onKey(e: KeyboardEvent): void {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const t = e.target as HTMLElement | null;
    const control = t?.closest('input, select, button, textarea');
    if (e.key === 'k' || e.key === 'K') void this.kill();
    else if (e.key === 'r' || e.key === 'R') this.rewind();
    else if (e.key === ' ' && !control) {
      e.preventDefault();
      this.playPause();
    } else if (!control && e.key === 'ArrowRight') this.seek(this.seq() + 1);
    else if (!control && e.key === 'ArrowLeft') this.seek(this.seq() - 1);
  }

  private crashesSoFar(seq: number): number {
    return this.player().events.filter((e) => e.seq <= seq && e.type === 'app.crash').length;
  }

  private nextPoint(): string | undefined {
    const next = this.player().events.find((e) => e.seq >= this.seq() && e.type === 'step.reached');
    return next?.payload?.['point'] as string | undefined;
  }

  /** With the universes on screen, a change of protections recomputes all of them. */
  private reexplore(): void {
    if (this.universes.request())
      this.panel()?.run(this.protections(), this.scenario(), this.seed());
  }

  private async rerun(o: {
    play: boolean;
    from?: number;
    to?: 'crash';
    at?: number;
  }): Promise<void> {
    const mine = ++this.generation;
    this.pause();
    try {
      const { report, ms } = await this.engine.run({
        scenario: this.scenario(),
        protections: this.protections(),
        seed: this.seed(),
        crashPlan: [...this.crashPlan()],
      });
      if (mine !== this.generation) return;
      this.error.set('');
      this.ms.set(ms);
      this.report.set(report);
      const at = o.at === undefined ? undefined : Math.min(o.at, this.last());
      this.seq.set(at ?? (o.to === 'crash' ? (this.crashSeq() ?? 0) : (o.from ?? 0)));
      if (o.play) this.play();
    } catch (e) {
      if (mine === this.generation) this.error.set(e instanceof Error ? e.message : String(e));
    }
  }

  private play(): void {
    if (this.last() === 0) return;
    if (this.atEnd()) this.seq.set(0);
    this.pause();
    this.playing.set(true);
    const step = () => {
      if (this.seq() >= this.last()) {
        this.pause();
        return;
      }
      this.seq.update((s) => s + 1);
      const started = performance.now();
      const settle = () => {
        // Wait for walks and flights to end, but never forever.
        if (this.sync.busy() && performance.now() - started < MAX_WAIT_MS)
          this.timer = setTimeout(settle, 80);
        else this.timer = setTimeout(step, DWELL_MS[this.event()?.type ?? ''] ?? STEP_MS);
      };
      this.timer = setTimeout(settle, 60);
    };
    this.timer = setTimeout(step, STEP_MS);
  }

  private pause(): void {
    clearTimeout(this.timer);
    this.playing.set(false);
  }
}
