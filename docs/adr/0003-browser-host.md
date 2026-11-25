# ADR 0003: Browser host

- Status: accepted
- Date: 2026-11-25

`EngineClient` is the only way the UI reaches an engine; `WorkerClient` runs the WASM build in one module worker. The log
crosses as JSON, TypeScript types are generated from C# (`blackout types`) and a test fails if they are stale.
The UI folds the log with its own reducer; an e2e test compares it with the C# reducer at every event of four runs.
Killing the power re-runs the same input with one more crash: the prefix is identical, so the playhead does not move.

Measured on Edge 158, Windows, Release build: whole site 5.46 MB gzip; 128 runs (16 configurations x 4 scenarios, with and
without one crash) median 84 ms, p95 136 ms, max 150 ms, including JSON both ways.

Open problem for stage 4: at that cost 1,000 universes take roughly 84 s (extrapolated) on one worker. Candidates, unmeasured:
skip the log JSON while exploring, a pool of workers, a compiled EF model, AOT.

The trimmed linker embedded local build paths until `TrimmerRemoveSymbols` was set; `scripts/build-site.mjs` fails on any.
