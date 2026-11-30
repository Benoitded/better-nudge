# Changelog

## 0.1.0

- Better Auth plugin (>=1.7) that sends reminder emails by reconciliation: `sequence`, `step`, `on`, `last`, with `stopWhen`, `stillEligible` and a `candidates` escape hatch. Steps need an explicit stable `id`.
- Activity tracking (`signup`, `login`, `email_verified` built in, `nudgeTrack` and `nudgeBackfill` for the rest), a client plugin and a `clientEvents` allowlist for browser events.
- Providers in `better-nudge/providers`: `resend`, `cloudflare` (Workers binding), `cloudflareApi`, `postmark`, `smtp`, and `resendWebhook` for bounces and complaints. Any other provider is a function; an error with `retryable: false` (what the built-in senders throw when the email may have left) is never retried. `send` and templates get an abort `signal`; React templates use a `render` option.
- Cron: `GET` or `POST /nudge/run` with a separate `cronSecret` (Vercel Schedules send it by themselves), and `auth.api.nudgeRun()` for Cloudflare Cron Triggers and custom schedulers.
- Scaling: batched evaluation, a run lock (`locked`), `maxRunMs` with `stoppedBy`, stuck sends reported and never resent.
- Time: `sendWindow` in the person's time zone (`outside_hours`, retried by the next run).
- Safe by default: dry run first, grace window, daily budget, circuit breaker, no duplicate sends, time limits on your callbacks.
- Privacy: signed one-click unsubscribe, `NudgePreferences` and a built-in preferences page (English or French), tokens that can only unsubscribe, suppression (bounces, complaints, admin), `canReceive` for consent, `retention`, `auth.api.nudgeExportUser`, and everything deleted with the account.
- React admin (`better-nudge/react`) with sequences (by name, a mode switch, each step on a timeline), next-run plan, send history, a People tab, preview and test send, and French labels (`frLabels`). `GET /nudge/admin/sequences` returns each sequence's `label` and `description`.
- Marketing steps only go to verified addresses (`unverified` skip reason); transactional steps ignore the rule, and `sendToUnverified: true` lifts it.
- `secret` is optional: the links in emails are signed with a key derived from Better Auth's secret (HMAC-SHA256 over a fixed label), and accepted under every version of Better Auth's `secrets` and its legacy secret, so a versioned rotation keeps them working. When neither is usable, or Better Auth runs on its public default secret, Better Auth keeps working and better-nudge turns itself off: one `console.error` at startup, then runs, previews and email links answer 503 `NUDGE_DISABLED` (organization sequences without the organization plugin too). Only an explicit `secret` under 32 characters throws, in `nudge()`.
- Every endpoint error is `{ error, code }` with a stable `code` (`NUDGE_ERROR_CODES`, `NudgeErrorCode`, `$ERROR_CODES` on the server and client plugins).
- Rate limits on `/nudge/track` (60 a minute) and `/nudge/preferences*` (30), overridable with Better Auth's `rateLimit.customRules`. `/nudge/unsubscribe*` has none, so a one-click unsubscribe from a mail provider's shared IPs is never refused.
- Headless hooks (`useNudgePreferences`, `useNudgeSequences`, `useNudgePlan`, `useNudgeSends`, `useNudgePerson`, `useNudgeEmailPreview`) that the components are built on, each tab as its own component (`NudgeSequences`, `NudgePlan`, `NudgeSends`, `NudgePerson`, `NudgeEmailPreview`), and an `unstyled` prop on every component.
- `colorScheme` (`"light"`, `"dark"`, `"system"`) on every component, and the stylesheet follows an app's own theme (`data-theme`, `.dark`, `.light` on an ancestor) before the OS.
- `useNudgePreferences.update` is optimistic: the switch flips at once and goes back if the server refuses.
- The email preview is as tall as the email (up to 800 px, then it scrolls), and the plain-text view keeps its height.
- Below 640 px the next-run list, the sent list and the People tables stack each row as label and value instead of scrolling sideways.
- CommonJS code can `require()` the package on Node 20.19+ or 22.12+ (a `default` export condition).
- Generate the schema with `npx auth@latest` on Node 22+, not the old `@better-auth/cli`.
- Organizations (Better Auth's organization plugin): `scope: "organization"` sequences with `recipients` (roles, default `["owner"]`, or a function), `on("organization.created")`, organization activity through `nudgeTrack({ body: { organizationId, event } })` (and from the browser for a member), `member.invited`, `member.added` and `member.removed` recorded automatically, `ctx.organization` in templates, the organization's name in the admin. `nudgeSend` and `nudgeActivity` carry an optional `organizationId` (indexed on `nudgeActivity`), and a `nudgeActivity` row belongs to a user or to an organization, so its `userId` is optional.
- The unique keys are table-level unique indexes, so every adapter creates them, MongoDB's included (MongoDB stays untested).
- Tested on Postgres (PGlite) and SQLite, through Better Auth's Kysely, Drizzle and Prisma adapters.
