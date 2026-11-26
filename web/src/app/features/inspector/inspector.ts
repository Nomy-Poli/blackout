import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import type { RowChange, SimEvent } from '../../engine/schema.generated';
import { SOURCES } from './source.generated';

const CONTEXT = 7;

/** Plain-language names for event types. */
const EXPLAIN: Partial<Record<string, string>> = {
  'request.sent': 'The customer sends the order.',
  'request.received': 'The App receives the order.',
  'step.reached': 'The App reaches a point where power could be lost.',
  'db.sql': 'SQL sent to the database.',
  'db.memory': 'Rows changed in the App’s memory only. Nothing is saved yet.',
  'db.rows': 'Rows written to the database.',
  'tx.begin': 'A transaction starts: nothing in it is permanent until commit.',
  'tx.committed': 'Commit: everything in the transaction is now permanent.',
  'tx.rolledback': 'Rollback: everything in the transaction is undone.',
  'payment.charged': 'The bank charges the card. This cannot be undone by the App.',
  'payment.deduplicated': 'The bank recognises the idempotency key and does not charge again.',
  'payment.declined': 'The bank declines the card.',
  'payment.replylost': 'The bank charged the card, but its answer never reached the App.',
  'mail.sent': 'A confirmation email leaves. It cannot be unsent.',
  'app.crash': 'Power lost. The App’s memory and open transactions are gone.',
  'app.restart': 'Power is back. A new App starts with empty memory.',
  'client.retry': 'The customer tries again.',
  'client.noreply': 'The customer gets no answer.',
  'client.reply': 'The customer gets an answer.',
  'verdict.violation': 'The checker found a broken rule.',
  'verdict.defect': 'The checker found a defect a customer would notice.',
};

/**
 * What happened at the playhead, in the words of the code: the C# line that caused it, the SQL that really ran
 * in that step, and the rows before and after.
 */
@Component({
  selector: 'bl-inspector',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './inspector.html',
  styleUrl: './inspector.css',
})
export class Inspector {
  readonly events = input.required<readonly SimEvent[]>();
  readonly seq = input.required<number>();

  protected readonly event = computed(() => this.events()[this.seq()]);
  protected readonly explain = computed(() => EXPLAIN[this.event()?.type ?? ''] ?? '');

  /** The step around the playhead: from the last crash point reached up to the next one. */
  private readonly step = computed(() => {
    const all = this.events();
    const at = this.seq();
    let from = at;
    while (from > 0 && all[from].type !== 'step.reached') from--;
    let to = at + 1;
    while (to < all.length && all[to].type !== 'step.reached') to++;
    return all.slice(from, to);
  });

  /** The nearest event with a source location, at or before the playhead. */
  protected readonly located = computed(() => {
    const all = this.events();
    for (let i = this.seq(); i >= 0; i--) if (all[i]?.sourceRef) return all[i];
    return undefined;
  });

  protected readonly code = computed(() => {
    const ref = this.located()?.sourceRef;
    const text = ref ? SOURCES[ref.file] : undefined;
    if (!ref || !text) return undefined;
    const lines = text.split('\n');
    const first = Math.max(1, ref.line - CONTEXT);
    const last = Math.min(lines.length, ref.line + CONTEXT);
    return {
      file: ref.file,
      line: ref.line,
      lines: lines.slice(first - 1, last).map((t, i) => ({ n: first + i, t })),
    };
  });

  protected readonly sql = computed(() =>
    this.step()
      .filter((e) => e.type === 'db.sql')
      .map((e) => String(e.payload?.['sql'] ?? '')),
  );

  protected readonly rows = computed<readonly (RowChange & { kind: string })[]>(() =>
    this.step().flatMap((e) =>
      e.type === 'db.rows' || e.type === 'db.memory'
        ? (e.dbDelta ?? []).map((r) => ({
            ...r,
            kind:
              e.type === 'db.memory' ? 'in memory' : e.payload?.['tx'] ? 'in transaction' : 'saved',
          }))
        : [],
    ),
  );

  protected columns(r: RowChange): string[] {
    return [...new Set([...Object.keys(r.before ?? {}), ...Object.keys(r.after ?? {})])];
  }

  protected changed(r: RowChange, c: string): boolean {
    return (r.before?.[c] ?? null) !== (r.after?.[c] ?? null);
  }
}
