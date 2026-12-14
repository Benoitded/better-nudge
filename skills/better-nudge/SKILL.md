---
name: better-nudge
description: Use when adding reminder, drip, onboarding or lifecycle emails to an app that uses Better Auth, or when working with the better-nudge plugin (sequences, steps, the cron run, the admin, unsubscribes). Covers the integration path, the pitfalls that resend or lose emails, and where its docs live.
---

# better-nudge

better-nudge is a Better Auth plugin (1.7 or later) that sends reminder emails by reconciliation. Sequences are declared in code. A cron calls one route; each run reads the database, works out which step is due for whom, checks again right before sending, and records each send under a unique key. There is no per-user workflow to start or cancel: when the person does the thing, the email is simply no longer due.

The full docs ship with the package: read `node_modules/better-nudge/docs/` for the installed version before writing code. `README.md` there is the index; the pages are `tables.md`, `sequences.md`, `organizations.md`, `providers.md`, `cron.md`, `admin.md`, `gdpr.md`, `operations.md`, `api.md` and `benchmarks.md`.

## Integration path

1. `npm install better-nudge`. Peers: `better-auth` and `@better-auth/core` `>=1.7.0 <2`; `react >=18` only for the admin and preferences components.
2. Add `nudge({ ... })` to `betterAuth({ plugins })` with `from`, `send` (a provider from `better-nudge/providers`, or any function), `cronSecret` (16+ characters), `canReceive` and `sequences`. Every step needs an explicit `id`.
3. `canReceive` is required as soon as a step is marketing (the default category): return true for the people who may receive marketing emails (their consent, or the project's soft opt-in rule). `canReceive: () => true` sends to every verified address. Ask the user which rule applies; do not pick one silently.
4. Create the four tables with `npx auth@latest generate` (or `migrate` with the Kysely adapter), on Node 22 or later, against a local or empty database. Never the old `@better-auth/cli`: it drops the unique indexes the no-duplicate guarantee relies on.
5. If a sequence starts on `signup`, index `user.createdAt` yourself (the plugin never touches Better Auth's tables).
6. Schedule `GET /api/auth/nudge/run` every 5 to 15 minutes with `Authorization: Bearer <cronSecret>` (Vercel Schedules send it by themselves), or call `auth.api.nudgeRun()` from your own scheduler.
7. Add `nudgeClient()` from `better-nudge/client` to `createAuthClient`, and mount `<NudgeAdmin client={authClient} />` from `better-nudge/react` (with `better-nudge/react/styles.css`) behind the app's admin guard.
8. A sequence starts in `dry_run` unless its code sets `mode` or the admin saved one (the admin's wins). Keep that default, read the plan and the previews in the admin, then switch each sequence to live there.
9. Record what people do: `auth.api.nudgeTrack({ body: { userId, event } })` on the server, or `authClient.nudge.track({ event })` in the browser for events listed in `clientEvents`.

## `start` or `candidates`

- `start: on("signup")`, `on("event")` or `last("event")` when the anchor is a Better Auth signup or an event the plugin records. The plugin finds the people itself.
- `candidates: async ({ now, window }) => rows` when "who is eligible" lives elsewhere (invoices, carts, trials). Each row is `{ userId, anchor, ref?, data? }`. Add `stillEligible` for a last check right before sending.

## Pitfalls

- **Step ids and sequence ids are part of the send key.** Renaming one resends that step to everyone still inside grace. Insert or remove steps freely; never rename an id.
- **Anchors must be stable.** Never `new Date()` or anything derived from `now` as an anchor: an anchor in the future or within a second of now is refused, and a moving anchor is a new key.
- **One person, several objects: pass `ref`.** Two unpaid invoices of one person without `ref` get one reminder between them. With `ref: invoice.id` each gets its own. Keep the ref stable.
- **Marketing vs transactional.** `category: "transactional"` (a receipt, "confirm your email") ignores unsubscribes and the verified-address rule (a suppressed address still gets nothing), and needs no `canReceive`. Everything else is marketing and carries a one-click unsubscribe.
- **Grace** (default `48h`): a step due for longer than this is never sent. This is what keeps the first deploy from emailing every old user. Do not raise it to "catch up".
- **History before the install**: `stopWhen` only knows events recorded since then. Call `auth.api.nudgeBackfill` once per event (`rows: [{ userId, firstAt, lastAt, count }]`), for example `login` from the `session` table.
- **Escape every value** put into `html` with `escapeHtml`: names and tracked `data` come from users.
- **Retention** defaults to 365 days (old send rows deleted, old activity data cleared). `retention: false` keeps everything; a value under the longest step plus grace plus one day throws at startup.
- **Errors** from the routes are `{ message, code }`, like Better Auth's own.

## Checking your work

Run the app's tests, then open the admin: the Next run tab shows what the next run would send and why the others are skipped. A run report (`auth.api.nudgeRun()` or the cron route) lists per sequence `sent`, `dryRun`, `failed` and each skip reason.
