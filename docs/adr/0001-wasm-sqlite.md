# ADR 0001: Run the engine in the browser on .NET WASM + EF Core + SQLite

- Status: accepted
- Date: 2026-11-25
- Evidence: [`spikes/0001-wasm-sqlite`](../../spikes/0001-wasm-sqlite)

## Decision

The public demo runs real EF Core code against real SQLite, on .NET 10 WASM, inside a single module Web Worker
loaded by Angular. The database file lives in MEMFS. No threads, so no COOP/COEP headers.

EF Core assemblies are rooted against trimming (fallback A); everything else stays fully trimmed.

## What was tried

| Attempt | Result |
|---|---|
| Full trimming | **Failed at runtime**: `MissingConstructor_Name, EntryCurrentValueComparer<int>` while EF validated its model |
| A: root `Microsoft.EntityFrameworkCore` + `.Abstractions`, `.Relational`, `.Sqlite` and the app | **Works**; costs +0.53 MB gzip |
| B: compiled model / C: raw `Microsoft.Data.Sqlite` | Not needed, not tried |

## What was proven (all asserted in code, 6,000+ passing scenario executions, 0 failures)

- Runs in a Worker with `crossOriginIsolated === false`.
- EF insert, commit and explicit rollback.
- Crash = an `await` that never completes after `SaveChanges`, before `Commit`. Neither `catch` nor `finally` ran
  (the control run, without a crash, did run `finally`).
- At the crash the dying connection saw the uncommitted value (8). After reopening, only the committed value (9) remained.
- Stronger check: the raw database and `-journal` bytes were copied while the transaction was still open. Opening the
  copy yielded 9, so SQLite recovered the file itself, with no cooperative rollback by the dead connection.
- Three.js moved an object using the stock value carried by engine events.
- Release build served under `/blackout/`, no console errors, no failed requests.

## Measurements

Windows 11 development machine. Edge 158 headless, fresh context per load, median of 5, unless noted.

| Metric | Value | Target |
|---|---|---|
| Transferred, gzip (engine 5.35 MB + web 0.18 MB) | **5.53 MB** | 12 MB, ceiling 20 |
| Same files, Brotli | 4.48 MB | |
| Engine ready, localhost | 0.69 s | |
| Engine ready, shaped link (nominal 20 Mbit/s) | **2.9 s** | 8 s |
| Engine ready + first scenario, shaped | 4.5 s | |
| First scenario (cold, builds the EF model) | 1.4-1.5 s (2.4 s once, in the in-app browser) | |
| Warm scenario, median per 1,000-run batch | **15-25 ms**, p95 26-46 ms | |
| 1,000 scenarios | 17-26 s | |
| Longest main-thread gap during 1,000 runs (one run, in-app browser) | 9.6 ms | 100 ms |
| Managed memory after 1,000 / 5,000 runs | 12.68 / 12.91 MB | flat |
| WASM heap after 1,000 / 3,000 / 5,000 runs | 100 / 121 / 121 MB | |
| Publish time, incremental | 67 s | |

Versions: runtime 10.0.15, EF Core 10.0.15, SQLite 3.53.3, Angular 22.3, three 0.187.

## Consequences

- EF Core emits IL2026/IL2104 trim warnings. The product will suppress them only in the WASM project, and every EF feature the
  product uses must be exercised by a browser test of the published Release build, because a trim failure appears only there.
- SQLite's varargs `sqlite3_db_config` raises WASM0001 and cannot be called. Do not call it.
- The published app assembly contained the local build path, including the Windows user name. Product builds must set
  `PathMap`/`ContinuousIntegrationBuild` and CI must check for it before anything is deployed.
- The EF model must be warmed up right after boot, behind the landing scene; cold cost is 1.4 s or more.
- At about 20 ms per run, 1,000 universes take about 20 s. Results must stream in, as specified. AOT, a compiled model
  and cheaper world setup (copy a template database file) are open optimisations, none measured yet.
- Managed memory is flat. The WASM heap never shrinks and grew once more at batch 3, so a plateau is likely but not
  proven; keep the planned periodic Worker restart.
- The shaped link is a local approximation (a token bucket; a single stream reached only 6.7 Mbit/s because of timer
  granularity), so the real 20 Mbit/s number may differ.

## Not verified

Firefox, WebKit, phones, a real GitHub Pages deployment (including whether it compresses `.wasm`), and the
`after-effect-before-ack` crash points. The scenario is far smaller than the real checkout.

## Prior art and name check (same day)

Not exhaustive: GitHub, Hacker News, NuGet, web search. No tool found that combines real code, exhaustive crash
points, rewind and proofs. Closest: CristianoRC/EDA-Simulator (Vue; probabilistic failure simulation of brokers) and
microsoft/coyote (schedule exploration for C#, not crash points).

`Blackout`, `Blackout.Testing` on NuGet and `Nomy-Poli/blackout` on GitHub: not found, so apparently free. The npm name
`blackout` is taken (not needed). The word is shared: the most-starred GitHub repository by that name (about 1,000 stars) is
a tool for killing anti-malware processes. No relevant product or trademark surfaced in one web search, which is not a legal check.
