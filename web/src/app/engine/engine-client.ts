import { Injectable, inject, signal, DOCUMENT } from '@angular/core';
import type { Signal } from '@angular/core';
import type { CompactResult } from './explorer';
import type { FromWorker, ToWorker } from './protocol';
import type { RunReport, RunRequest } from './schema.generated';

export type EngineStatus =
  | { state: 'loading'; loaded: number; total: number }
  | { state: 'ready' }
  | { state: 'failed'; message: string };

export interface TimedReport {
  report: RunReport;
  ms: number;
}

/** The UI talks to an engine only through this. It cannot tell which implementation is behind it. */
export abstract class EngineClient {
  abstract readonly label: string;
  abstract readonly status: Signal<EngineStatus>;
  /** How many universes can run at the same time. */
  abstract readonly parallelism: number;
  abstract run(request: RunRequest): Promise<TimedReport>;
  abstract describeStates(request: RunRequest): Promise<string[]>;
  abstract runCompact(request: RunRequest, withRecoveryPoints: boolean): Promise<CompactResult>;
}

type Pending = { resolve: (m: FromWorker) => void; reject: (e: Error) => void };

/** One worker with its own .NET runtime and its own SQLite files. */
class Connection {
  private readonly worker: Worker;
  private readonly pending = new Map<number, Pending>();
  private nextId = 1;
  readonly ready: Promise<void>;
  busy = 0;

  constructor(base: string, onProgress?: (loaded: number, total: number) => void) {
    this.worker = new Worker(new URL('./engine.worker', import.meta.url), { type: 'module' });
    let started!: () => void;
    let failed!: (e: Error) => void;
    this.ready = new Promise((resolve, reject) => ((started = resolve), (failed = reject)));
    this.worker.onerror = (e) =>
      failed(new Error(e.message || 'The engine worker could not start.'));
    this.worker.onmessage = ({ data: m }: MessageEvent<FromWorker>) => {
      if (m.kind === 'progress') onProgress?.(m.loaded, m.total);
      else if (m.kind === 'ready') started();
      else if (m.kind === 'failed' && m.id === null) failed(new Error(m.message));
      else if (m.kind === 'failed') this.take(m.id!)?.reject(new Error(m.message));
      else this.take(m.id)?.resolve(m);
    };
    this.worker.postMessage({ kind: 'boot', base } satisfies ToWorker);
  }

  async ask(build: (id: number) => ToWorker): Promise<FromWorker> {
    await this.ready;
    const id = this.nextId++;
    this.busy++;
    try {
      return await new Promise((resolve, reject) => {
        this.pending.set(id, { resolve, reject });
        this.worker.postMessage(build(id));
      });
    } finally {
      this.busy--;
    }
  }

  terminate(): void {
    this.worker.terminate();
    for (const p of this.pending.values()) p.reject(new Error('stopped'));
  }

  private take(id: number): Pending | undefined {
    const p = this.pending.get(id);
    this.pending.delete(id);
    return p;
  }
}

@Injectable()
export class WorkerClient extends EngineClient {
  readonly label = 'In your browser';
  private readonly base = inject(DOCUMENT).baseURI;
  private readonly _status = signal<EngineStatus>({ state: 'loading', loaded: 0, total: 0 });
  readonly status = this._status.asReadonly();
  /** Each worker holds a runtime of about 100 MB, so phones get fewer. */
  readonly parallelism = WorkerClient.pickParallelism();
  private readonly main: Connection | undefined;
  private extra: Connection[] = [];

  constructor() {
    super();
    if (typeof Worker === 'undefined' || typeof WebAssembly === 'undefined') {
      this._status.set({
        state: 'failed',
        message: 'This browser cannot run WebAssembly in a worker.',
      });
      return;
    }
    this.main = new Connection(this.base, (loaded, total) =>
      this._status.set({ state: 'loading', loaded, total }),
    );
    this.main.ready.then(
      () => this._status.set({ state: 'ready' }),
      (e: Error) => this._status.set({ state: 'failed', message: e.message }),
    );
  }

  private static pickParallelism(): number {
    const cores = navigator.hardwareConcurrency || 2;
    const memory = (navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? 8;
    const phone = matchMedia('(pointer: coarse)').matches || memory < 4;
    return Math.max(1, Math.min(phone ? 2 : 4, cores - 1));
  }

  async run(request: RunRequest): Promise<TimedReport> {
    const m = await this.need().ask((id) => ({ kind: 'run', id, request }));
    if (m.kind !== 'report') throw new Error('Unexpected answer from the engine.');
    return { report: m.report, ms: m.ms };
  }

  async describeStates(request: RunRequest): Promise<string[]> {
    const m = await this.need().ask((id) => ({ kind: 'states', id, request }));
    if (m.kind !== 'states') throw new Error('Unexpected answer from the engine.');
    return m.states;
  }

  async runCompact(request: RunRequest, withRecoveryPoints: boolean): Promise<CompactResult> {
    // Extra workers start on first use; the browser serves their downloads from cache.
    while (this.extra.length < this.parallelism - 1) this.extra.push(new Connection(this.base));
    const all = [this.need(), ...this.extra];
    const free = all.reduce((a, b) => (b.busy < a.busy ? b : a));
    const m = await free.ask((id) => ({ kind: 'compact', id, request, withRecoveryPoints }));
    if (m.kind !== 'compact') throw new Error('Unexpected answer from the engine.');
    return m.result;
  }

  private need(): Connection {
    if (!this.main) throw new Error('The engine is not available.');
    return this.main;
  }
}
