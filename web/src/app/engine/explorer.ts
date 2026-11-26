import type { RunRequest, Scenario, Verdict } from './schema.generated';

/** What a worker answers for one universe. Mirrors Engine.RunCompact in C#. */
export interface CompactResult {
  verdict: Verdict;
  crashed: number;
  findings: { rule: string; message: string }[];
  points?: string[];
}

export interface UniverseResult extends CompactResult {
  index: number;
  scenario: Scenario;
  plan: string[];
}

export const ALL_SCENARIOS: readonly Scenario[] = [
  'HappyCheckout',
  'LastItem',
  'PaymentDeclined',
  'LostReply',
];

export interface ExploreRequest {
  /** One scenario, or 'All' for the four in a row. */
  scenario: Scenario | 'All';
  protections: number;
  seed: number;
  pairs: boolean;
}

export type RunCompact = (
  request: RunRequest,
  withRecoveryPoints: boolean,
) => Promise<CompactResult>;

/**
 * Crash Everywhere, the same walk as Explorer.Explore in C#: a baseline that discovers every crash point,
 * one run per point, and with pairs one run per point met during recovery from each single crash.
 * Runs go out in parallel; every result keeps the index of its place in the walk, so the order in which
 * the workers finish never changes what is shown.
 */
export class Exploration {
  private stopped = false;
  private nextIndex = 0;
  readonly results: UniverseResult[] = [];
  /** Universes known to be needed so far. Grows as baselines and recoveries reveal more points. */
  planned = 0;

  constructor(
    readonly request: ExploreRequest,
    private readonly run: RunCompact,
    private readonly parallel: number,
    private readonly onResult: (r: UniverseResult, e: Exploration) => void,
  ) {}

  get done(): number {
    return this.results.length;
  }

  get wasStopped(): boolean {
    return this.stopped;
  }

  stop(): void {
    this.stopped = true;
  }

  async start(): Promise<void> {
    const scenarios = this.request.scenario === 'All' ? ALL_SCENARIOS : [this.request.scenario];
    for (const scenario of scenarios) {
      if (this.stopped) return;
      await this.walk(scenario);
    }
  }

  private async walk(scenario: Scenario): Promise<void> {
    this.planned += 1;
    const baseline = await this.execute(scenario, [], false);
    if (!baseline) return;
    const singles = (baseline.points ?? []).map((p) => [p]);
    this.planned += singles.length;
    const recovered: UniverseResult[] = [];
    await this.pool(scenario, singles, this.request.pairs, (r) => {
      recovered.push(r);
      this.planned += r.points?.length ?? 0;
    });
    // Singles finish in any order; pairs follow the order of the singles, so the walk is deterministic.
    const pairs = recovered
      .sort((a, b) => a.index - b.index)
      .flatMap((r) => (r.points ?? []).map((second) => [r.plan[0], second]));
    if (this.request.pairs) await this.pool(scenario, pairs, false, () => undefined);
  }

  private async pool(
    scenario: Scenario,
    plans: string[][],
    recovery: boolean,
    after: (r: UniverseResult) => void,
  ): Promise<void> {
    let cursor = 0;
    const lane = async () => {
      while (!this.stopped && cursor < plans.length) {
        const r = await this.execute(scenario, plans[cursor++], recovery);
        if (r) after(r);
      }
    };
    await Promise.all(Array.from({ length: this.parallel }, lane));
  }

  private async execute(
    scenario: Scenario,
    plan: string[],
    recovery: boolean,
  ): Promise<UniverseResult | undefined> {
    if (this.stopped) return undefined;
    const index = this.nextIndex++;
    const { protections, seed } = this.request;
    const r = await this.run({ scenario, protections, seed, crashPlan: plan }, recovery);
    if (this.stopped) return undefined;
    const result: UniverseResult = { ...r, index, scenario, plan };
    this.results.push(result);
    this.onResult(result, this);
    return result;
  }
}
