import type { CompactResult } from './explorer';
import type { RunReport, RunRequest } from './schema.generated';

export type ToWorker =
  | { kind: 'boot'; base: string }
  | { kind: 'run'; id: number; request: RunRequest }
  | { kind: 'states'; id: number; request: RunRequest }
  | { kind: 'compact'; id: number; request: RunRequest; withRecoveryPoints: boolean };

export type FromWorker =
  | { kind: 'progress'; loaded: number; total: number }
  | { kind: 'ready' }
  | { kind: 'report'; id: number; report: RunReport; ms: number }
  | { kind: 'states'; id: number; states: string[] }
  | { kind: 'compact'; id: number; result: CompactResult }
  | { kind: 'failed'; id: number | null; message: string };
