# ADR 0004: Crash Everywhere in the browser

- Status: accepted
- Date: 2026-11-26

## Decision

- The walk (baseline, every single crash, every crash during recovery) lives in TypeScript (`engine/explorer.ts`)
  and mirrors `Explorer.Explore` in C#. Each universe runs in the engine through `RunCompact`, which returns the
  verdict and only the crash points the walk needs, never the log.
- Universes run on a pool of workers, each with its own .NET runtime and SQLite files: up to 4 on a computer, 2 on a
  phone, never more than the cores minus one. Extra workers start on first use, from the browser cache.
- Every result keeps the index of its place in the walk; pairs follow the order of the singles. The finishing order of
  the workers cannot change what is shown.
- The page refreshes at most five times a second while results stream in.
- The grid is one `InstancedMesh` of merged mini-cities floating above the street; a tile grows into its colour when
  its result arrives. A click that is not a drag picks a city and replays it in the Lab.
- "All four scenarios" exists because no single configuration reaches a thousand universes with seed 1. The count on
  screen is always the count that ran.

## Evidence (e2e, Edge 158 headless, Windows, 14 cores, one test at a time)

| | Result |
|---|---|
| Browser counts equal the native CLI, verdict by verdict | Happy F, LastItem 7, LostReply 0 with pairs; all four scenarios F with pairs |
| All four scenarios, every protection, pairs | **1,743 universes** (1,452 green, 291 orange, 0 red) |
| Time for those 1,743 | 64 s and 92 s in two runs (37-53 ms each, 4 engines). Under heavy load from other processes, 162 s |
| Frames with all 1,743 cities on screen | 60 fps (headless; the GPU was not checked separately) |
| Longest main-thread task while exploring | 55-59 ms. 141 ms when two browsers shared the CPU, before the five-per-second refresh |
| Stop | Keeps exactly the universes that finished, says "stopped early" |

## Rejected: Mono AOT

An AOT build of the engine was still compiling after 36 minutes and was stopped, with no size or speed measured. Too
slow for CI as it stands; it may be retried later as an optional release build.

## Not verified

Phones, Firefox, WebKit, memory of four runtimes on a small device, and anything above seed 1.
