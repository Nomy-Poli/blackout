# ⚡ Blackout

**What if your server died right here?**

![A customer pays, the power goes out, and the money is gone](docs/img/blackout-story.gif)

**[▶ Live demo](https://nomy-poli.github.io/blackout/)** · runs entirely in your browser · no sign-up, no install

## Try it in 10 seconds

1. Open the demo and watch a customer buy a lamp.
2. Tick **Transaction**, then pick the crash point `A/charge:after-effect-before-ack#1`.
3. The lights go out right after the card was charged. Drag the timeline to the end: **$450 charged. No order.**
4. Press **Fix it**, then **Show me every universe**.

## What is going on

A real order service, written in C# with Entity Framework Core and SQLite, runs inside your browser on .NET WebAssembly.
Blackout cuts its power at every point where it touches the outside world, restarts it, and checks eight rules about money,
stock and orders. Each run is one "universe"; the street shows one of them, the grid above it shows all of them.
Four protections (transaction, retry, idempotency key, transactional outbox) can be switched on to watch red turn green,
or, sometimes, stay red.

| | |
|---|---|
| ![The street](docs/img/readme-street.png) | ![Blackout](docs/img/readme-blackout.png) |
| ![The verdict](docs/img/readme-verdict.png) | ![The inspector](docs/img/readme-inspector.png) |

## How it works

![Every crash point in every scenario: red without protection, green after "Fix it"](docs/img/fix-it.gif)

Each small city is one universe: the same order, with the power cut at a different point. Red means money or stock
went wrong, orange means a customer would notice, green means every rule held. "Fix it" switches the protections on
and reruns all of them.

```mermaid
flowchart LR
  UI[Angular + Three.js<br/>street, timeline, inspector] -- request --> W1[Web Worker<br/>.NET 10 WASM]
  W1 --> Core[Blackout.Core<br/>virtual clock, crash points,<br/>explorer]
  Core --> Checkout[Blackout.Checkout<br/>order process, protections,<br/>invariants]
  Checkout --> EF[EF Core] --> DB[(SQLite file<br/>per universe)]
  Checkout --> Fakes[simulated bank<br/>and mail]
  W1 -- event log --> UI
  UI -- many universes --> Pool[pool of workers]
```

- **Deterministic.** A virtual clock, a seeded random generator and a single-threaded scheduler: the same input gives the
  same event log, byte for byte.
- **Real crashes.** At a crash point the business code awaits something that never completes, so not even its `finally`
  blocks run. Open transactions are lost; committed rows stay. Tests prove both.
- **Crash points are discovered, not listed.** A baseline run records every point the code reaches; the explorer then
  crashes at each one, and optionally again during recovery.
- **Everything on screen comes from the log.** The street, the vault, the coins and the verdicts are folded from the
  events of a real run. A test compares the browser's reducer with the C# one at every event.

## Results, computed by the engine

Worst verdict over a run without crashes plus one run per crash point (seed 1). T = transaction, R = retry,
I = idempotency key, O = outbox.

| T R I O | Happy checkout | Last item | Payment declined | Lost reply |
|---|---|---|---|---|
| none | 🔴 | 🔴 | 🔴 | 🔴 |
| T | 🔴 | 🔴 | 🟠 | 🔴 |
| R | 🔴 | 🔴 | 🔴 | 🔴 |
| T R I | 🟠 | 🟠 | 🟢 | 🟠 |
| O | 🔴 | 🔴 | 🟠 | 🔴 |
| I O | 🟠 | 🟠 | 🟠 | 🟠 |
| R I O | 🟠 | 🟠 | 🟢 | 🟠 |
| T R I O | 🟠 | 🟠 | 🟢 | 🟠 |

🟢 every rule holds · 🟠 money is safe, a customer would notice (a lost request, a duplicate or missing email) · 🔴 a rule broke

Two findings worth reading:

- **Retry alone makes things worse.** Without an idempotency key, retrying after a lost answer charges the card twice.
- **Transaction + retry + idempotency is not enough for the last item.** With seeds 3 and 4 the customer is charged,
  the crash rolls the order back, another customer takes the last item, and the retry finds nothing left. The outbox
  avoids it by committing the reservation before the charge.

Regenerate the full table with `dotnet run --project src/Blackout.Cli -- matrix`.

## What is simulated and what is real

| Real | Simulated |
|---|---|
| The C# order process, EF Core, SQLite, transactions, commits, rollbacks | The bank and the mail service (small in-memory fakes that survive crashes) |
| The verdicts: eight invariants checked against the final state | Time: a virtual clock, one thread, deterministic interleaving |
| The source shown in the inspector, copied in at build time | The street and its people: a picture of the event log |

## Limits

- Only the App crashes. Disks never lose data and the database keeps its promises.
- At most two crashes per run. "Every universe" means every crash point reached for the chosen seed: thorough, not a proof.
- The SQL Server version with a process that is really killed (Docker) is not built yet.

## Run it locally

Requirements: .NET SDK 10.0.400 with the `wasm-tools` workload, Node 22, Microsoft Edge for the end-to-end tests.

```sh
dotnet workload install wasm-tools
cd web && npm ci && cd ..
node scripts/build-site.mjs        # engine + web into artifacts/site/blackout
node scripts/serve-site.mjs 4173   # http://127.0.0.1:4173/blackout/
```

Tests:

```sh
dotnet test --solution Blackout.slnx -c Release       # engine: verdicts, determinism, crashes, mutations
cd web && npx playwright test                         # browser: lab, universes, sharing, accessibility, phone
```

CI runs the engine tests and builds the site on every push. GitHub's runners have no GPU, so the browser suite runs
there only when started by hand; it is meant for a machine with a graphics card.

## Project layout

```
src/Blackout.Core        virtual clock, event log, crash points, explorer (no EF, no browser)
src/Blackout.Checkout    order process, protections, invariants, universe runner
src/Blackout.Data*       EF Core context and the SQLite provider
src/Blackout.Wasm        exports for the browser worker
src/Blackout.Cli         run, explore, matrix, TypeScript schema
web/                     Angular app: engine client, 3D scene, lab, universes, inspector
tests/                   engine tests
docs/                    crash model, decisions (adr/), assets
```

## Testing model

- **Golden:** all 16 configurations × 4 scenarios, compared with predictions written before the first run.
- **Checking the checker:** each of the eight rules must catch a bug injected on purpose.
- **Determinism and rewind:** random inputs, byte-identical logs, rewinding equals replaying.
- **Browser equals native:** the universe counts in the browser match the CLI, verdict by verdict.

## Inspirations

Deterministic simulation testing as practised by FoundationDB and TigerBeetle, Jepsen, and the transactional outbox
and idempotency-key patterns.

## Built with AI

Built with the help of Claude (Anthropic). Every claim on this page is backed by a test or a measurement in the repository.

## License

[MIT](LICENSE). Third-party textures are CC0, listed in [docs/ASSETS.md](docs/ASSETS.md).
