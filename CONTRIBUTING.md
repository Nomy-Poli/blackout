# Contributing

Thanks for looking. Before a pull request:

1. `dotnet format Blackout.slnx --verify-no-changes --exclude spikes` and `cd web && npx prettier --check "src/**/*.{ts,html,css}" "e2e/*.ts"`
2. `dotnet test --solution Blackout.slnx -c Release`
3. `node scripts/build-site.mjs` then `cd web && npx playwright test`

Ground rules: nothing on screen may be invented. Every number, colour and animation must come from a real run's
event log. If something is simulated, say so in the UI and in the README.
