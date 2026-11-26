import { Injectable, computed, inject, signal } from '@angular/core';
import { EngineClient } from '../../engine/engine-client';
import { Exploration } from '../../engine/explorer';
import type { ExploreRequest, UniverseResult } from '../../engine/explorer';
import type { Scenario, Verdict } from '../../engine/schema.generated';

export interface ExplorationSummary {
  label: string;
  request: ExploreRequest;
  run: number;
  counts: Record<Verdict, number>;
  seconds: number;
  complete: boolean;
}

const EMPTY: Record<Verdict, number> = { Green: 0, Orange: 0, Red: 0, Inconclusive: 0 };

/** Crash Everywhere for the page: runs one exploration at a time and keeps a history to compare. */
@Injectable()
export class UniversesStore {
  private readonly engine = inject(EngineClient);
  private exploration: Exploration | undefined;
  private pending: UniverseResult[] = [];
  private flushQueued = false;
  private startedAt = 0;

  readonly request = signal<ExploreRequest | undefined>(undefined);
  readonly results = signal<readonly UniverseResult[]>([]);
  readonly planned = signal(0);
  readonly running = signal(false);
  readonly selected = signal(-1);
  readonly history = signal<readonly ExplorationSummary[]>([]);
  readonly error = signal('');
  readonly counts = computed(() => {
    const c = { ...EMPTY };
    for (const r of this.results()) c[r.verdict]++;
    return c;
  });
  readonly seconds = signal(0);

  get parallelism(): number {
    return this.engine.parallelism;
  }

  async start(request: ExploreRequest, label: string): Promise<void> {
    this.stop();
    const e = new Exploration(
      request,
      (r, p) => this.engine.runCompact(r, p),
      this.engine.parallelism,
      (r) => this.receive(r),
    );
    this.exploration = e;
    this.pending = [];
    this.request.set(request);
    this.results.set([]);
    this.planned.set(1);
    this.selected.set(-1);
    this.error.set('');
    this.running.set(true);
    this.startedAt = performance.now();
    try {
      await e.start();
    } catch (err) {
      if (this.exploration === e) this.error.set(err instanceof Error ? err.message : String(err));
    }
    if (this.exploration !== e) return;
    this.flush();
    this.running.set(false);
    this.history.update((h) => [
      ...h,
      {
        label,
        request,
        run: e.done,
        counts: this.counts(),
        seconds: this.seconds(),
        complete: !e.wasStopped && !this.error(),
      },
    ]);
  }

  stop(): void {
    this.exploration?.stop();
  }

  /** Index of the last universe opened in the Lab, and the plan to replay. */
  readonly opened = signal(-1);
  readonly openPlan = signal<
    { scenario: Scenario; plan: readonly string[]; nonce: number } | undefined
  >(undefined);
  private nonce = 0;

  pick(index: number): void {
    const r = this.results()[index];
    if (!r) return;
    this.selected.set(index);
    this.opened.set(index);
    this.openPlan.set({ scenario: r.scenario, plan: r.plan, nonce: ++this.nonce });
  }

  private receive(r: UniverseResult): void {
    this.pending.push(r);
    // Results arrive many times per frame; the page updates at most five times a second,
    // so a long exploration never competes with drawing for the main thread.
    if (!this.flushQueued) {
      this.flushQueued = true;
      setTimeout(() => requestAnimationFrame(() => this.flush()), 200);
    }
  }

  private flush(): void {
    this.flushQueued = false;
    const e = this.exploration;
    if (!e || this.pending.length === 0) return;
    // Both lists are almost in order already: merge instead of sorting everything again.
    const fresh = this.pending.sort((a, b) => a.index - b.index);
    const old = this.results();
    const all: UniverseResult[] = [];
    let i = 0;
    let j = 0;
    while (i < old.length || j < fresh.length) {
      all.push(
        j >= fresh.length || (i < old.length && old[i].index < fresh[j].index)
          ? old[i++]
          : fresh[j++],
      );
    }
    this.pending = [];
    this.results.set(all);
    this.planned.set(Math.max(e.planned, all.length));
    this.seconds.set((performance.now() - this.startedAt) / 1000);
  }
}
