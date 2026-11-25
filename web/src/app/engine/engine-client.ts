import { Injectable, inject, signal, DOCUMENT } from '@angular/core';
import type { Signal } from '@angular/core';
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
  abstract run(request: RunRequest): Promise<TimedReport>;
  abstract describeStates(request: RunRequest): Promise<string[]>;
}

type Pending = { resolve: (m: FromWorker) => void; reject: (e: Error) => void };

@Injectable()
export class WorkerClient extends EngineClient {
  readonly label = 'In your browser';
  private readonly document = inject(DOCUMENT);
  private readonly _status = signal<EngineStatus>({ state: 'loading', loaded: 0, total: 0 });
  readonly status = this._status.asReadonly();
  private readonly pending = new Map<number, Pending>();
  private nextId = 1;
  private readonly worker: Worker | undefined;

  constructor() {
    super();
    if (typeof Worker === 'undefined' || typeof WebAssembly === 'undefined') {
      this.fail('This browser cannot run WebAssembly in a worker.');
      return;
    }
    this.worker = new Worker(new URL('./engine.worker', import.meta.url), { type: 'module' });
    this.worker.onmessage = ({ data }: MessageEvent<FromWorker>) => this.receive(data);
    this.worker.onerror = (e) => this.fail(e.message || 'The engine worker could not start.');
    this.send({ kind: 'boot', base: this.document.baseURI });
  }

  async run(request: RunRequest): Promise<TimedReport> {
    const m = await this.ask((id) => ({ kind: 'run', id, request }));
    if (m.kind !== 'report') throw new Error('Unexpected answer from the engine.');
    return { report: m.report, ms: m.ms };
  }

  async describeStates(request: RunRequest): Promise<string[]> {
    const m = await this.ask((id) => ({ kind: 'states', id, request }));
    if (m.kind !== 'states') throw new Error('Unexpected answer from the engine.');
    return m.states;
  }

  private ask(build: (id: number) => ToWorker): Promise<FromWorker> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.send(build(id));
    });
  }

  private send(m: ToWorker): void {
    this.worker?.postMessage(m);
  }

  private receive(m: FromWorker): void {
    switch (m.kind) {
      case 'progress':
        this._status.set({ state: 'loading', loaded: m.loaded, total: m.total });
        return;
      case 'ready':
        this._status.set({ state: 'ready' });
        return;
      case 'failed':
        if (m.id === null) this.fail(m.message);
        else this.take(m.id)?.reject(new Error(m.message));
        return;
      default:
        this.take(m.id)?.resolve(m);
    }
  }

  private take(id: number): Pending | undefined {
    const p = this.pending.get(id);
    this.pending.delete(id);
    return p;
  }

  private fail(message: string): void {
    this._status.set({ state: 'failed', message });
    for (const p of this.pending.values()) p.reject(new Error(message));
    this.pending.clear();
  }
}
