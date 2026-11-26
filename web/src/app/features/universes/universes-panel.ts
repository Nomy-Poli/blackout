import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { DecimalPipe } from '@angular/common';
import { UniversesStore } from './universes-store';
import type { Scenario, Verdict } from '../../engine/schema.generated';

const NAMES: Record<number, string> = {
  1: 'Transaction',
  2: 'Retry',
  4: 'Idempotency',
  8: 'Outbox',
};
const ICON: Record<Verdict, string> = { Green: '✓', Orange: '!', Red: '✕', Inconclusive: '?' };

export function describeProtections(p: number): string {
  const on = [1, 2, 4, 8].filter((b) => (p & b) !== 0).map((b) => NAMES[b]);
  return on.length ? on.join(' + ') : 'No protection';
}

/** Crash Everywhere: run every crash point, watch the verdicts arrive, read them as a table. */
@Component({
  selector: 'bl-universes-panel',
  imports: [DecimalPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './universes-panel.html',
  styleUrl: './universes-panel.css',
})
export class UniversesPanel {
  readonly scenario = input.required<Scenario>();
  readonly protections = input.required<number>();
  readonly seed = input(1);
  protected readonly store = inject(UniversesStore);
  protected readonly pairs = signal(false);
  protected readonly everyScenario = signal(false);
  protected readonly filter = signal<Verdict | 'All'>('All');
  protected readonly limit = signal(100);
  protected readonly icon = ICON;
  protected readonly verdicts: readonly Verdict[] = ['Red', 'Orange', 'Green', 'Inconclusive'];
  protected readonly describe = describeProtections;

  protected readonly filtered = computed(() => {
    const f = this.filter();
    const all = this.store.results().map((r, i) => ({ ...r, position: i }));
    return f === 'All' ? all : all.filter((r) => r.verdict === f);
  });
  protected readonly shown = computed(() => this.filtered().slice(0, this.limit()));
  protected readonly percent = computed(() => {
    const p = this.store.planned();
    return p ? Math.round((100 * this.store.results().length) / p) : 0;
  });

  /**
   * Explores the given setup. The Lab passes its values directly: right after a click,
   * the inputs of this component still hold the previous ones.
   */
  run(
    protections = this.protections(),
    scenario: Scenario = this.scenario(),
    seed = this.seed(),
  ): void {
    const name = this.everyScenario() ? 'All scenarios' : scenario;
    void this.store.start(
      {
        scenario: this.everyScenario() ? 'All' : scenario,
        protections,
        seed,
        pairs: this.pairs(),
      },
      `${name} · ${describeProtections(protections)}${this.pairs() ? ' · pairs' : ''}`,
    );
  }

  protected plan(p: readonly string[]): string {
    return p.length === 0 ? 'no crash' : p.join(' then ');
  }

  protected setFilter(v: string): void {
    this.filter.set(v as Verdict | 'All');
    this.limit.set(100);
  }
}
