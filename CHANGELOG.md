# Changelog

## 0.1.0

- Better Auth plugin that sends reminder emails by reconciliation: `sequence`, `step`, `on`, `last`, with `stopWhen`, `stillEligible` and a `candidates` escape hatch.
- Activity tracking (`signup`, `login`, `email_verified` built in, `nudgeTrack` and `nudgeBackfill` for the rest) and a client plugin.
- Safe by default: dry run first, grace window, daily budget, circuit breaker, no duplicate sends (keys on stable step ids), time limits on your callbacks, signed one-click unsubscribe.
- `POST /nudge/run` for crons, and a React admin (`better-nudge/react`) with sequences, next-run plan, send history, preview and test send.
