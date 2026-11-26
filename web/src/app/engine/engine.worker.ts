/// <reference lib="webworker" />
import type { FromWorker, ToWorker } from './protocol';
import type { RunReport } from './schema.generated';
import type { CompactResult } from './explorer';

interface EngineExports {
  Run(request: string): string;
  DescribeAll(request: string): string;
  RunCompact(request: string, withRecoveryPoints: boolean): string;
}

let engine: EngineExports | undefined;
const post = (m: FromWorker) => postMessage(m);

async function boot(base: string): Promise<void> {
  const url = new URL('engine/_framework/dotnet.js', base).href;
  const { dotnet } = await import(/* @vite-ignore */ url);
  const runtime = await dotnet
    .withModuleConfig({
      onDownloadResourceProgress: (loaded: number, total: number) =>
        post({ kind: 'progress', loaded, total }),
    })
    .create();
  const exports = await runtime.getAssemblyExports(runtime.getConfig().mainAssemblyName);
  engine = exports.Blackout.Wasm.Engine as EngineExports;
  post({ kind: 'ready' });
}

addEventListener('message', async ({ data }: MessageEvent<ToWorker>) => {
  const id = data.kind === 'boot' ? null : data.id;
  try {
    if (data.kind === 'boot') {
      await boot(data.base);
      return;
    }
    if (!engine) throw new Error('The engine has not started.');
    const request = JSON.stringify(data.request);
    if (data.kind === 'run') {
      const started = performance.now();
      const report = JSON.parse(engine.Run(request)) as RunReport;
      post({ kind: 'report', id: data.id, report, ms: performance.now() - started });
    } else if (data.kind === 'compact') {
      const result = JSON.parse(
        engine.RunCompact(request, data.withRecoveryPoints),
      ) as CompactResult;
      post({ kind: 'compact', id: data.id, result });
    } else {
      post({
        kind: 'states',
        id: data.id,
        states: JSON.parse(engine.DescribeAll(request)) as string[],
      });
    }
  } catch (e) {
    post({ kind: 'failed', id, message: e instanceof Error ? e.message : String(e) });
  }
});
