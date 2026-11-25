# ADR 0002: Engine structure

- Status: accepted
- Date: 2026-11-25

1. **A custom virtual-time scheduler, no threads.** Determinism and never-resuming crashes both follow from owning every
   suspension. Consequence: an async call that truly leaves the thread would break a run, so the SQL Server host
   (stage 6) needs its own driver.
2. **Crash points are explicit in `AppRuntime`, not in EF interceptors.** Interceptors would lose the business file and
   line that the Inspector shows. A test forbids side effects that bypass this class.
3. **`Checkout` depends on `Data`, not on a provider.** The business code uses EF Core directly because showing real EF
   code is the point. `Core` depends on the runtime only. Both are enforced by tests.
4. **Predictions were committed before the first run** (`Predictions.cs`). All 64 cells matched on the first run.
5. **Evidence over counts.** Each violation lists log sequence numbers and rows.

Cost: about 41 ms per run natively on Windows (1,430 runs in 58-60 s), mostly opening files and writing journals on NTFS.
Browser cost is to be measured in stage 2.
