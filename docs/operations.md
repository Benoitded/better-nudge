# Operations

## Send window

Keep emails to daytime in the person's own time zone ([`examples/readme/send-window.ts`](https://github.com/Benoitded/better-nudge/blob/main/examples/readme/send-window.ts)):

```ts
sendWindow: {
  from: 9, // included
  to: 18, // excluded; from 22 to 6 wraps midnight
  timeZone: (user) => user.timeZone as string | undefined, // an IANA name
  defaultTimeZone: "Europe/Paris", // default "UTC"
},
```

Hours are whole numbers from 0 to 23, `from` and `to` must differ, and `grace` must be at least 24h (startup throws otherwise), so a step due at night is still in grace when the window opens. An email outside the window is skipped `outside_hours` and retried by the next run. The window is checked last, so those rows still go through your callbacks (stop functions, `canReceive`, `stillEligible`) on every run: keep them cheap. The window is judged once, at the start of the run. An unknown time zone (`"Mars/Olympus"`) falls back to `defaultTimeZone` and never fails the run. It applies to every sequence.

## Scaling

- **Measured** (`pnpm bench`, [benchmarks](benchmarks.md)): on PGlite in process (no network) on an Apple M4 Pro, a first live run over 100,000 users (1,781 due, 1,087 sent, `maxPerRun` raised) takes about 1 s and 3,547 database calls, then 80 ms and 89 calls once nothing new is due; at 300,000 users, 2.6 s then 0.3 s. Beyond the scan, the cost follows the rows due, not the users: about 8 calls per 50 due rows, plus 3 per email sent.
- **Over the network** every call is a round trip: with 1 ms added to each, the 100,000 user run takes 5.7 s (14.3 s before the checks were batched). Keep the database close to where the run executes.
- **Batches**: candidates are read 500 at a time, not all in memory, and checked 50 at a time, each chunk on one batched read; the rows that pass are read again in one batch right before they are sent (see [Safety](#safety)).
- **One run at a time**: a run takes a lock (the `$lock` row of `nudgeSetting`, see [Tables](tables.md#nudgesetting)). A second one, started while the first is working, does nothing and returns `locked: true`, so the daily budget is never exceeded by overlapping crons. The run refreshes its lock as it goes, so only a lock left untouched for `maxRunMs` plus 60 s (a crashed run) is taken over. If the old run was only slow, it sees at its next refresh that it lost the lock and stops with `stoppedBy: "lockLost"`. That refresh comes between rows, so it holds as long as one row's callbacks, render and send (each bounded by `callbackTimeoutMs` or `sendTimeoutMs`, 30 s by default) stay well under `maxRunMs` plus 60 s; raise those timeouts past it and a slow row may still send after another run took over. Even then one email is never sent twice: its key is claimed once. The lock needs the unique key on `nudgeSetting.sequence`.
- **`maxRunMs`** (default 240000): past it, the run starts no new email, and reports `stoppedBy: "deadline"`; the next run picks up. Keep it under your platform's function limit. `maxPerRun` (default 200) is the circuit breaker: `tripped: true`, `stoppedBy: "maxPerRun"`.
- **Stuck sends**: a row left `claimed` by a run that died mid-send, older than 2 x `sendTimeoutMs` plus 60 s, is counted as `stuck` in the report and shown in the admin. It is never resent: the email may have left.
- **Index `user.createdAt`** when a sequence starts on `signup` (see [Tables](tables.md#index-usercreatedat)).

## Safety

The run never sends the same email twice and prefers a missed email to a duplicate.

```mermaid
stateDiagram-v2
  direction LR
  [*] --> claimed: key reserved (unique)
  claimed --> dry_run: sequence in dry run
  claimed --> sent: provider accepted
  claimed --> failed: send threw or timed out
  failed --> claimed: next run, if retryable (3 attempts max)
  claimed --> stuck: run died mid-send
  note right of stuck: shown in the admin, never resent
```

- Only a `send` that throws is retried, up to 3 attempts, and not when the error carries `retryable: false`. So when the email may have gone out (a network error or a 5xx after the request left, with no idempotency key to dedupe the retry), throw `Object.assign(new Error("..."), { retryable: false })`: the row is failed for good. The built-in senders do this for you (see [Providers](providers.md)).
- A `send` that times out (`sendTimeoutMs`, default 30 s), a process that crashes mid-send and a stuck `claimed` row are never retried. A `send` aborted by the timeout counts as timed out whatever error it throws on abort.
- `send` receives an `idempotencyKey` (the row's key): pass it to your provider if it supports one.
- After each row's checks and callbacks, its unsubscribes, suppression, user (and, for a marketing step, whether the address is still verified), start and stop events and, for an organization, members are read again before its send, in one batch for up to 50 rows. At that re-check, everything the row stands on (those reads, the other checks, your `stopWhen` functions, `stillEligible` and `canReceive`) is at most 49 sends and at most 5 seconds old: once 5 s have passed since a chunk's read, the rows still waiting are checked again on a new read, callbacks included. The one exception is the first row of a chunk when its own callbacks take longer than 5 s. The 5 s are counted at the re-check: rendering the template and claiming the row come after it. An unsubscribe that lands inside that window is seen by the next run.
- A step already sent to a person on one anchor is not sent on another (for the same `ref`, when rows carry one); a send that may have left (failed for good, or still `claimed` after a crash) counts as sent there. A retryable failure is retried by the next run, never twice in one run.

## Rate limits

The public routes carry Better Auth rate limits, per IP: `/nudge/track` 60 a minute, `/nudge/preferences*` 30 a minute. Better Auth applies them in production (or with `rateLimit: { enabled: true }`) and answers 429 past them. Override one with Better Auth's own `rateLimit.customRules`, which wins over a plugin's rules:

```ts
betterAuth({ rateLimit: { customRules: { "/nudge/track": { window: 60, max: 300 } } } });
```

`/nudge/unsubscribe*` gets a ceiling no one reaches (a million a minute), on purpose. Without a rule of its own, Better Auth would apply its global limit (100 per 10 s). Gmail and Yahoo send one-click unsubscribes (RFC 8058) from shared IPs, and without a client IP Better Auth counts the whole app in one bucket: a 429 there would leave the mail client showing "Unsubscribed" while the row is never written and the emails go on. Every request needs a valid HMAC token, so a limit would protect nothing.

## Databases

Tested against Postgres (PGlite) and SQLite (Node's `node:sqlite`, Node 22.5 or later to run that suite; the plugin itself needs Node 20), through Better Auth's Kysely, Drizzle and Prisma adapters. MySQL goes through the same Better Auth adapter calls but is not tested. **MongoDB is untested**: the unique keys are table-level indexes, which the MongoDB adapter creates like any other: it runs its index creation before the first write to each collection, in each process, and a write fails when that creation fails (a collection that already holds duplicate keys, say), so nothing is sent without the index.
