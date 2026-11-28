# Changelog

## 0.1.0

- Better Auth plugin (>=1.7) that sends reminder emails by reconciliation: `sequence`, `step`, `on`, `last`, with `stopWhen`, `stillEligible` and a `candidates` escape hatch. Steps need an explicit stable `id`.
- Activity tracking (`signup`, `login`, `email_verified` built in, `nudgeTrack` and `nudgeBackfill` for the rest), a client plugin and a `clientEvents` allowlist for browser events.
- Providers in `better-nudge/providers`: `resend`, `cloudflare` (Workers binding), `cloudflareApi`, `postmark`, `smtp`, and `resendWebhook` for bounces and complaints. Any other provider is a function; an error with `retryable: false` (what the built-in senders throw when the email may have left) is never retried. `send` and templates get an abort `signal`; React templates use a `render` option.
- Cron: `GET` or `POST /nudge/run` with a separate `cronSecret` (Vercel cron works as is), and `auth.api.nudgeRun()` for Cloudflare Cron Triggers and custom schedulers.
- Scaling: batched evaluation, a run lock (`locked`), `maxRunMs` with `stoppedBy`, stuck sends reported and never resent.
- Time: `sendWindow` in the person's time zone (`outside_hours`, retried by the next run).
- Safe by default: dry run first, grace window, daily budget, circuit breaker, no duplicate sends, time limits on your callbacks.
- Privacy: signed one-click unsubscribe, `NudgePreferences` and a built-in preferences page (English or French), tokens that can only unsubscribe, suppression (bounces, complaints, admin), `canReceive` for consent, `retention`, `auth.api.nudgeExportUser`, and everything deleted with the account.
- React admin (`better-nudge/react`) with sequences, next-run plan, send history, a People tab, preview and test send, and French labels (`frLabels`).
- Generate the schema with `npx auth@latest`, not the old `@better-auth/cli`.
- Tested on Postgres (PGlite) and SQLite.
