# Changelog

## 0.1.0

Initial release.

- A Better Auth plugin (1.7 or later) that sends reminder emails by reconciliation: each run reads the current state, works out which step is due for whom, checks again right before sending, and records each email under a unique key so it is never sent twice.
- Sequences in code: `sequence`, `step`, `on`, `last`, with `stopWhen`, `stillEligible`, explicit stable step ids, and `candidates` for eligibility that lives in your own data, with a `ref` so each object (an invoice, a cart) gets its own emails.
- Activity tracking: `signup`, `login` and `email_verified` built in, `nudgeTrack` and `nudgeBackfill` on the server, and a client plugin with a `clientEvents` allowlist for the browser.
- Organizations, with Better Auth's organization plugin: sequences about a workspace, sent to its owners or any roles, with member events recorded for you.
- Providers with no dependency: Resend, Postmark, Cloudflare (binding and REST), SMTP, or your own function; a Resend webhook suppresses bounced and complaining addresses.
- A cron route (`GET` or `POST /nudge/run`, its own `cronSecret`) and `auth.api.nudgeRun()` for any scheduler, with a run lock, a deadline, a circuit breaker and a report.
- Safe by default: every sequence starts in dry run, a grace window keeps old users from a blast on the first deploy, a daily budget per person, and a missed email is preferred to a duplicate.
- Marketing and transactional categories: marketing emails carry one-click unsubscribe (RFC 8058), honour opt-outs, only go to verified addresses, and need an explicit `canReceive` consent rule.
- Preferences: a built-in unsubscribe page in English and French, a `NudgePreferences` component, and routes by session or signed link.
- GDPR tools: export, suppression, deletion with the account, and a retention period on by default (365 days) that deletes old send rows and clears old activity data.
- A send window in each person's time zone.
- A React admin: sequences with their last 30 days, an email playground with sample values or a real person's, the next run's plan, the send history, and a People tab; each tab is also a component, with headless hooks, themes, dark mode and French labels.
- Errors in Better Auth's shape, `{ message, code }`, with stable codes in `NUDGE_ERROR_CODES` and `$ERROR_CODES`.
- Admin access follows Better Auth's admin plugin (`adminRoles`, `adminUserIds`) and reads the session from the database.
- Typed `getPlugin("nudge")`, a `version` on the plugins, ESM with `require()` support on Node 20.19+ and 22.12+.
- Tested on Postgres and SQLite through the Kysely, Drizzle and Prisma adapters; docs ship in the package under `docs/`.
