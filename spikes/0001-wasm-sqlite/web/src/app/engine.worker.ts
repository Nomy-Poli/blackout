/// <reference lib="webworker" />
interface Exports { Engine: { RunOne(): Promise<string>; RunMany(n: number): Promise<string> } }
let engine: Exports['Engine'];
(globalThis as Record<string, unknown>)['__emit'] = (json: string) =>
  postMessage({ kind: 'event', data: JSON.parse(json) });
addEventListener('message', async ({ data }) => {
  try {
    if (data.kind === 'boot') {
      const t = performance.now();
      const url = new URL('engine/_framework/dotnet.js', data.base).href;
      const { dotnet } = await import(/* @vite-ignore */ url);
      const rt = await dotnet.create();
      const cfg = rt.getConfig();
      engine = ((await rt.getAssemblyExports(cfg.mainAssemblyName)) as Exports).Engine;
      postMessage({ kind: 'ready', data: { bootMs: performance.now() - t, isWorker: typeof WorkerGlobalScope !== 'undefined' && self instanceof WorkerGlobalScope, isolated: self.crossOriginIsolated, heap: rt.Module.HEAPU8.length } });
      (globalThis as Record<string, unknown>)['__rt'] = rt;
    } else if (data.kind === 'one') {
      const t = performance.now();
      const r = JSON.parse(await engine.RunOne());
      postMessage({ kind: 'one', data: { ...r, wallMs: performance.now() - t } });
    } else if (data.kind === 'many') {
      const t = performance.now();
      const r = JSON.parse(await engine.RunMany(data.n));
      const rt = (globalThis as Record<string, any>)['__rt'];
      postMessage({ kind: 'many', data: { ...r, wallMs: performance.now() - t, heap: rt.Module.HEAPU8.length } });
    }
  } catch (e) { postMessage({ kind: 'error', data: String((e as Error)?.stack ?? e) }); }
});
