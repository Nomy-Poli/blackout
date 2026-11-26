# ADR 0005: Share links, the Inspector, accessibility

- Status: accepted
- Date: 2026-11-26

1. **A link is the run's input plus a time**, in the URL hash: version, scenario, protections, seed, crash points, event
   number. No server, nothing personal. Anything malformed, too long (over 1,500 characters) or with an unknown crash-point
   shape is refused as a whole, and the page says why and shows the default run. The address bar follows the screen
   whenever time stops.
2. **The Inspector shows the source that was compiled**, copied into the site by `scripts/embed-source.mjs` before every
   build. The file is generated, never committed, so it cannot drift. Lines match because every event carries
   `CallerFilePath`/`CallerLineNumber` from `AppRuntime`.
3. **"This step"** is the span between two crash points. Its SQL and rows are the ones in the log for that span.
4. **Clicking the bank, the shop or the vault** jumps to the latest event of that place, at or before the playhead.
5. **Accessibility:** full keyboard (space, arrows, K, R), visible focus, live regions for verdicts, three dismissible
   tips at most, a pulse well under three per second and none under reduced motion, a 2D-only mode, no horizontal
   scroll at phone width. axe reports no serious or critical issues.

Evidence: 21 e2e tests pass in Edge 158 on Windows, including a phone profile (Pixel 7 emulation, touch).
Not tested: Firefox, WebKit, real phones, screen readers by hand.
