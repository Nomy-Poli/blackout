# Spike 0001 (throwaway)

Evidence for [ADR 0001](../../docs/adr/0001-wasm-sqlite.md). Not product code.

    (cd web && npm ci && npx ng build)
    sh assemble.sh
    node serve.mjs 4173        # open http://localhost:4173/blackout/

`assemble.sh` needs a POSIX shell and the `wasm-tools` workload. For the automated numbers, run
`serve.mjs 4174`, `serve-shaped.mjs 4175 4174 20`, then `measure/measure.mjs` (uses installed Edge).
