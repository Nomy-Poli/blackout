# Crash model

What a blackout means here, and what it does not.

## What crashes

Only the App process: request handlers and the outbox worker. The database, the payment provider, the mail provider and
the clients survive. After a crash a new App instance starts 30 virtual ticks later with empty memory.

## Where

Every side effect goes through `AppRuntime`, which declares crash points around it: `before`, `after`, and for calls to
the outside world `after-effect-before-ack`. Points are discovered by running; there is no hand-written list. A database
commit has no separate before-ack point: the state seen after it is the same as `after`.

Synchronous code between two points cannot be interrupted. Nothing durable changes between points.

## How, in the browser and the CLI

The crashing await never completes and its continuation is dropped, so no later line runs, including `catch` and `finally`.
Pending App work is discarded and its connections are closed without commit. Tests prove all three.

## Not modelled

- Damaged disks, torn pages, lost fsync. The database is assumed to keep its promises (`synchronous=OFF` is used because of this).
- Network partitions other than the one lost payment reply; more than one App instance; a crash of the database or a provider.
- True parallelism. Interleaving is deterministic: each crash point yields one tick to other actors.
- Blocking on SQLite's single writer. The App waits in virtual time instead of blocking the thread.
- Two crashes exhaust pairs, not longer sequences.

Payment and mail are simulated in memory. EF Core, SQL, transactions and rollback are real.

## Choices the specification left open

- With Outbox the client is answered `Accepted`, which is not a claim of payment.
- `RowVersion` is always checked, so the last item cannot be sold twice even with every switch off.
- Four attempts per client with Retry on (one plus three); the delay is longer than a restart and has seeded jitter.
- A missing payment answer, without Outbox, makes the App give the stock back and report an error. This is deliberately naive.
- Orange also covers a missing confirmation mail and a client who never learns the result.

## A result worth knowing

Transaction + Retry + Idempotency is red in **Last item**, but only for some seeds (3 and 4 among 1 to 4). Client A is charged, the
crash rolls A back, B takes the last item first, and A's retry finds nothing left: charged, no order. Outbox avoids
this by committing the reservation before the charge. With Outbox + Idempotency + Retry, no single crash (seeds 1 to 4) and no
pair of crashes (seed 1) in any scenario produced a red verdict. That is a tested result, not a proof for all seeds.
