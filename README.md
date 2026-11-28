# better-nudge

Reminder emails for [Better Auth](https://better-auth.com) (1.7 and later), by reconciliation. On every run the engine looks at the current state, works out which email is due and re-checks right before sending: there is no per-user workflow to start or cancel. If the person comes back, their anchor moves and the email is no longer due.

It works with any email provider (Resend, Postmark, Cloudflare, SMTP, or your own function), any host that can call a URL on a schedule, and it is built to be GDPR friendly: consent hook, one-click unsubscribe, preferences page, suppression, export, retention, and everything deleted with the account.

It never sends the same email twice, never nudges someone who already did the thing, never blasts your old users on the first deploy, and starts in dry run so you see what would go out before anything does.

## Quick start

About 15 minutes. Tick each box.

- [ ] **Install.** Peers: `better-auth >=1.7.0 <2`; `react >=18` only for the admin and preferences components.

  ```bash
  npm install better-nudge
  ```

- [ ] **Write your first template.** A template is a function that returns the email. Start with three small ones (more in [Templates](#templates)):

  ```ts
  // templates.ts
  import { escapeHtml, type Template } from "better-nudge";

  export const tips: Template = ({ user, unsubscribeUrl }) => ({
    subject: `${user.name ?? "Hi"}, three tips to get started`,
    html: `<p>Hi ${escapeHtml(user.name ?? "")},</p><p>...</p><a href="${unsubscribeUrl}">Unsubscribe</a>`,
    text: `Hi, ...\n\nUnsubscribe: ${unsubscribeUrl}`,
  });
  export const createAlert: Template = ({ unsubscribeUrl }) => ({
    subject: "Create your first alert",
    html: `<p>...</p><a href="${unsubscribeUrl}">Unsubscribe</a>`,
  });
  export const weMissYou: Template = ({ unsubscribeUrl }) => ({
    subject: "We miss you",
    html: `<p>...</p><a href="${unsubscribeUrl}">Unsubscribe</a>`,
  });
  ```

  The unsubscribe link and page are built in: nothing to set up.

- [ ] **Add the plugin.** Every step needs an explicit, stable `id` (see [Concepts](#concepts)).

  ```ts
  // auth.ts
  import { betterAuth } from "better-auth";
  import { last, nudge, on, sequence, step } from "better-nudge";
  import { resend } from "better-nudge/providers";
  import { createAlert, tips, weMissYou } from "./templates";

  export const auth = betterAuth({
    // database, emailAndPassword, ...
    plugins: [
      nudge({
        secret: process.env.NUDGE_SECRET!, // 32 characters at least
        cronSecret: process.env.CRON_SECRET!, // 16 characters at least
        from: "Acme <hello@acme.com>",
        send: resend({ apiKey: process.env.RESEND_API_KEY! }),
        // The events the browser may record with authClient.nudge.track (default: none).
        clientEvents: ["search", "first_search"],
        sequences: [
          sequence("welcome", {
            start: on("signup"),
            steps: [
              step("5d", { id: "tips", template: tips }),
              step("10d", { id: "first-alert", template: createAlert }),
            ],
            stopWhen: on("first_search"),
            // Sequences reach unverified addresses unless you say otherwise.
            stillEligible: ({ user }) => user.emailVerified === true,
          }),
          sequence("search_paused", {
            start: last("search"),
            steps: [step("10d", { id: "miss-you", template: weMissYou })],
          }),
        ],
      }),
    ],
  });
  ```

  Another provider? See [Providers](#providers).

- [ ] **Create the tables.** The plugin adds four (`nudgeActivity`, `nudgeSend`, `nudgeSetting`, `nudgeUnsubscribe`). Use the Better Auth 1.7 CLI:

  ```bash
  npx auth@latest generate   # writes the schema for your ORM
  npx auth@latest migrate    # or applies it directly (Kysely adapter)
  ```

  Do not use the old `@better-auth/cli` (1.4): it drops the plugin's indexes, and the no-duplicate guarantee relies on the unique keys. Without the CLI, take the tables from `nudgeSchema` (exported from `better-nudge`) and keep the unique keys; if the one on `nudgeSend.key` is missing the run notices the twin row after its claim, sends neither and logs an error. Without the one on `nudgeSetting.sequence` the run lock is not exclusive: two overlapping runs may both evaluate, and the daily budget is no longer guaranteed. Rename tables like with any Better Auth plugin: `nudge({ schema: { nudgeSend: { modelName: "nudge_sends" } } })` (see [`examples/readme/options.ts`](examples/readme/options.ts)).

  A `signup` sequence scans `user.createdAt` on every run: on a large user table, index it.

- [ ] **Set the environment variables.**

  | Variable | What | How |
  |---|---|---|
  | `NUDGE_SECRET` | Signs the links in emails. 32+ characters. Rotating it breaks the links already sent. | `openssl rand -base64 32` |
  | `CRON_SECRET` | Opens the cron route. 16+ characters, should differ from `NUDGE_SECRET`. | `openssl rand -base64 32` |
  | `RESEND_API_KEY` (or your provider's) | Sends the emails. | From your provider |
  | `BETTER_AUTH_URL` | Better Auth's base URL, where the links in emails point. Or pass `appUrl`. | Your public https URL |

- [ ] **Schedule the run**, every 5 to 15 minutes (see [Cron](#cron)). The simplest, on Vercel:

  ```json
  { "crons": [{ "path": "/api/auth/nudge/run", "schedule": "*/10 * * * *" }] }
  ```

- [ ] **Add the client and mount the admin.** The admin needs `nudgeClient()` on your auth client:

  ```ts
  // auth-client.ts
  import { createAuthClient } from "better-auth/react";
  import { nudgeClient } from "better-nudge/client";

  export const authClient = createAuthClient({ plugins: [nudgeClient()] });
  ```

  ```tsx
  // app/admin/nudge/page.tsx, behind your own admin guard
  import { NudgeAdmin } from "better-nudge/react";
  import "better-nudge/react/styles.css";
  import { authClient } from "../../../auth-client";

  export default function Page() {
    return <NudgeAdmin client={authClient} />;
  }
  ```

- [ ] **Watch it in dry run.** Every sequence starts in `dry_run`: runs record what they would send and send nothing. Open the admin page, read the plan and the previews, then switch each sequence to live there.

Then record what your users do, with `authClient.nudge.track({ event: "search" })` in the browser (only the events in `clientEvents`) or `auth.api.nudgeTrack` on the server (see [Events](#events)).

### Templates

A template is a function that returns the email. Escape anything the user typed (a name, a city) before putting it in `html`.

```ts
import { escapeHtml, type Template } from "better-nudge";

export const tips: Template = ({ user, unsubscribeUrl, appUrl }) => ({
  subject: `${user.name ?? "Hi"}, three tips to get started`,
  html: `<p>Hi ${escapeHtml(user.name ?? "")},</p><a href="${appUrl}">Open the app</a><a href="${unsubscribeUrl}">Unsubscribe</a>`,
  text: `Open the app: ${appUrl}\nUnsubscribe: ${unsubscribeUrl}`,
});
```

The context is `{ user, data, sequence, step, anchor, locale, unsubscribeUrl, appUrl, signal }`, where `step` is the step id and `signal` aborts when the template times out. A template may also return `replyTo` and `tags`, forwarded to `send`. `unsubscribeUrl` is set for `marketing` steps: put it in the body (the `List-Unsubscribe` headers are added for you).

React templates need a `render` option, for example `render` from `@react-email/render`. The text version is not derived: give it yourself.

```ts
import { render } from "@react-email/render";

export const welcome: Template = async ({ user }) => {
  const node = Welcome({ name: user.name ?? "" });
  return { subject: "Welcome", react: node, text: await render(node, { plainText: true }) };
};
// and in nudge({ ..., render: (node) => render(node) })
```

### Events

```ts
// In the browser, for the signed-in user. The event must be listed in `clientEvents` (default: none).
await authClient.nudge.track({ event: "search" });

// On the server, where the action happens.
await auth.api.nudgeTrack({ body: { userId: "u_1", event: "search", data: { city: "Lyon" } } });
```

`clientEvents: ["search"]` is the allowlist for the browser route; any other event answers 403, `login` and `email_verified` can never be sent from a browser, and `data` is capped at 4 KB of JSON. The server call has no such limits. `authClient` is `createAuthClient({ plugins: [nudgeClient()] })`, with `nudgeClient` from `better-nudge/client`.

## Cron

`GET` or `POST /api/auth/nudge/run` with `Authorization: Bearer <cronSecret>` runs every sequence and returns a report. No body is needed. Without `cronSecret` the route answers 401 `cron route disabled: set cronSecret`. `cronSecret` is separate from `secret`: the cron credential can be rotated at will, the one that signs emails cannot.

- **Vercel**: put the path in `vercel.json` as above and set `cronSecret` to the project's `CRON_SECRET`. Vercel's cron calls it with `GET` and the bearer header by itself.
- **Coolify or any server**: a scheduled task running
  `curl -fsS -H "Authorization: Bearer $CRON_SECRET" https://app.example.com/api/auth/nudge/run`
- **GitHub Actions**: a workflow on `schedule: [{ cron: "*/10 * * * *" }]` with the same `curl`, the secret in `secrets.CRON_SECRET`.
- **Cloudflare Cron Triggers** and any scheduler running your own code: call the server-side API, which needs no header and no HTTP. See [`examples/cloudflare/worker.ts`](examples/cloudflare/worker.ts).

  ```ts
  const report = await auth.api.nudgeRun();
  ```

Runs may overlap: only one evaluates, the other returns `{ locked: true }` (see [Scaling](#scaling)).

## Admin

```tsx
import { NudgeAdmin } from "better-nudge/react";
import "better-nudge/react/styles.css";

export default function Page() {
  return <NudgeAdmin client={authClient} />;
}
```

Four tabs, kept in `?nudgeTab=`: **Sequences** (mode of each, steps, 7 and 30 day counts, an email preview, "Send me a test"), **Next run** (the read-only plan: per sequence how many are due and why the others are skipped, then the first 500 emails due), **Sent** (the history, filterable, with the count of stuck sends) and **People** (look one person up by email: their last 100 sends, stuck ones marked, and unsubscribes, each of which an admin can undo; "Unsubscribe from all", "Suppress" after an inline confirmation, and a JSON export of that admin view, last 100 sends only: for a full access request use `auth.api.nudgeExportUser`). It needs `nudgeClient()` on your auth client. A test send renders with the chosen user's data but its unsubscribe link is yours.

Mount it behind your own admin guard; the routes check `isAdmin` as well. By default `isAdmin` splits `user.role` on commas (how Better Auth's admin plugin stores several roles) and looks for `admin`, so `"user, admin"` passes; pass your own for anything else: `nudge({ isAdmin: (user) => user.role === "owner" })` (see [`examples/readme/options.ts`](examples/readme/options.ts)).

The admin and the preferences component speak French with `locale="fr"` or `labels={frLabels}`, and any string is replaceable with `labels`:

```tsx
<NudgeAdmin client={authClient} locale="fr" labels={{ ...frLabels, sends: "Envoyés" }} />
```

Styling is one stylesheet with `nudge-` prefixed classes and CSS variables you can override on `:root` or `.nudge-admin`: `--nudge-accent`, `--nudge-bg`, `--nudge-fg`, `--nudge-muted`, `--nudge-border`, `--nudge-radius`, `--nudge-font`. It follows the OS color scheme.

## Concepts

- **Anchor**: the moment a step's delay counts from. `on("event")` anchors on the first time the event happened, `last("event")` on the latest. `signup` is read from `user.createdAt`; `login` (every new session) and `email_verified` are recorded by the plugin itself. Anything else you record with `track`.
- **Steps**: `step("36h" | "5d" | "2w" | "90m", { id, template, category?, preview? })`, in increasing delay order. Durations use `m`, `h`, `d`, `w`. Only the latest step that is due is sent: after a 10 day gap you get day 10, not day 5 then day 10.
- **Step ids are explicit and stable.** The id is part of the dedupe key, so you can insert or remove a step without resending the others, but renaming an id (or a sequence id) resends that step to everyone still inside its grace window. Ids, sequence ids and event names match `/^[a-z0-9][a-z0-9_.-]{0,63}$/`; a sequence cannot be called `all` or `suppressed`. The plugin throws at startup otherwise.
- **Dedupe key**: one email is `mode:sequence:step:user:anchor`.
- **Grace** (default `"48h"`): a step due for longer than this is never sent. This is what prevents a blast to old users the first time you deploy. For history older than the plugin, call `auth.api.nudgeBackfill` once so `stopWhen` knows what happened before install (see [Events](#events); `rows: [{ userId, firstAt, lastAt, count }]`). `login` and `email_verified` are only recorded from the install on: if a sequence starts or stops on them, backfill `login` from your `session` table (one row per user: min and max `createdAt`, count) and `email_verified` from `user.updatedAt` of the verified users.
- **stopWhen**: `on("event")` stops the sequence when the event happened after the anchor, or a function `({ userId, anchor, data, user }) => boolean | Promise<boolean>`. Pass an array to combine them (any one stops).
- **Categories**: `"marketing"` (default) has the unsubscribe link and headers, honours opt-outs and counts against the budget. `"transactional"` has none of that, for things like "confirm your email".
- **Budget**: `dailyBudget` (default 1) marketing emails per person over a rolling 24 hours. Sequences earlier in the array win. A step held back by the budget is retried by the next run until its grace expires.
- **Modes**: each sequence is `"off"`, `"dry_run"` or `"live"`. The default is `"dry_run"`. The admin's choice overrides the `mode` in code.
- **Staging**: set `testRecipient` and every live send goes to that address instead of the user's.

## Sequences

`sequence(id, { start | candidates, steps, stopWhen?, stillEligible?, mode?, label?, description? })`. `label` and `description` are what people see on the preferences page (default: the id).

When "who is eligible" lives in another system, use `candidates` instead of `start`, and `stillEligible` for a last check right before sending:

```ts
sequence("unpaid_invoice", {
  candidates: async ({ window }) => {
    const rows = await billing.unpaidBetween(window.from, window.to);
    return rows.map((r) => ({ userId: r.userId, anchor: r.dueAt, data: { invoice: r.number } }));
  },
  steps: [step("3d", { id: "reminder", category: "transactional", template: invoiceReminder })],
  stillEligible: async ({ data }) => !(await billing.isPaid(data?.invoice as string)),
});
```

`candidates` may over-select, the engine filters. The `anchor` may be a `Date`, an ISO string or a timestamp; a row without a string `userId` or a valid anchor is skipped (`error`) with a warning. The `anchor` must be stable from one run to the next (never `new Date()`): it is part of the dedupe key, and an anchor in the future or within a second of now is refused. A step already sent after its anchor is not sent again, which also covers an anchor that drifts with `now`.

Your callbacks (templates, stop functions, `stillEligible`, `candidates`) are bounded by `callbackTimeoutMs` (default 30 s): a template that hangs fails its email, a stop function or `stillEligible` that hangs or throws skips that person (`error`), a `candidates` that hangs fails its sequence for that run. Only templates receive an abort `signal` (`ctx.signal`); the others get none.

## Providers

`send` is a function `(email, { signal }) => Promise<{ id? } | void>`. The built-in ones live in `better-nudge/providers` and use only `fetch` (or the object you pass), so they run on edge runtimes and add no dependency.

```ts
import { cloudflare, cloudflareApi, postmark, resend, smtp } from "better-nudge/providers";

resend({ apiKey });
postmark({ serverToken, messageStream: "broadcast" });
cloudflare({ binding: env.EMAIL }); // Workers send_email binding
cloudflareApi({ accountId, apiToken }); // REST, from anywhere
smtp(nodemailerTransport); // anything with sendMail(), Nodemailer-shaped
```

| Provider | Idempotency | Notes |
|---|---|---|
| `resend` | `Idempotency-Key` header | every error is retried: Resend dedupes on the key |
| `postmark` | none | a 4xx is retried, a 5xx or a network error is not (the email may have left); `messageStream` is optional |
| `cloudflare`, `cloudflareApi` | none: sent as an `X-Nudge-Key` header | `cloudflareApi` retries a 4xx only, the binding never retries. Cloudflare rejects a `List-Unsubscribe` that is not https, so a local `http://` `appUrl` fails; use a tunnel |
| `smtp` | none: sent as `X-Nudge-Key` | only an SMTP reply (an error with a `responseCode`) is retried. Cannot abort: the send timeout still applies in the engine, the email may still leave |

Your own function receives `{ from, to, subject, html, text, replyTo, tags, headers, idempotencyKey }` and `{ signal }`. Pass `idempotencyKey` to your provider if it supports one. A thrown error is retried (up to 3 attempts), so when the email may have left (a network error, a 5xx, with no idempotency key behind it) throw an error with `retryable: false` (see [Safety](#safety)):

```ts
send: async ({ idempotencyKey, ...email }, { signal }) => {
  const res = await fetch("https://mail.example.com/send", {
    method: "POST",
    body: JSON.stringify(email),
    headers: { "idempotency-key": idempotencyKey },
    signal,
  });
  // A 4xx is a refusal: retried. A 5xx may hide an email that left: with an idempotency key the provider dedupes the
  // retry; without one, throw Object.assign(new Error(...), { retryable: false }) instead.
  if (!res.ok) throw new Error(`refused: ${res.status}`);
  return { id: res.headers.get("x-message-id") ?? undefined };
},
```

### Bounces and complaints (Resend)

`resendWebhook` is a request handler that checks Resend's Svix signature and suppresses the address on a permanent bounce or a complaint (soft bounces are ignored). Mount it on any route and register its URL and secret in Resend.

```ts
// app/api/webhooks/resend/route.ts
import { resendWebhook } from "better-nudge/providers";

export const POST = resendWebhook(auth, { secret: process.env.RESEND_WEBHOOK_SECRET! }); // "whsec_..."
```

For another provider, call `auth.api.nudgeSuppress({ body: { email, reason } })` from your own webhook.

## Preferences and GDPR

### Unsubscribe and preferences

Every marketing email carries a signed link and the `List-Unsubscribe` and `List-Unsubscribe-Post` headers (RFC 8058). The mail client's own button unsubscribes from all marketing emails, one click. The link opens a built-in page: a button for that sequence, an "all emails" checkbox and one checkbox per sequence the person can keep or turn off. Set `unsubscribe: { locale: "fr" }` for the French page (`"en"` by default). Transactional steps are never affected.

To use your own page instead, set `unsubscribe.redirectTo` (the token is added as `t`, any query string you put in it is kept) and render `<NudgePreferences>` there (`unsubscribe: { redirectTo: "/unsubscribe" }`, see [`examples/readme/options.ts`](examples/readme/options.ts)). The same component, without a token, serves your settings page for signed-in users:

```tsx
import { NudgePreferences } from "better-nudge/react";

<NudgePreferences client={authClient} />; // signed in: can opt out and back in
<NudgePreferences client={authClient} token={t} />; // from an email link
```

Behind it: `GET /nudge/preferences` and `POST /nudge/preferences/update` (`{ scope: "all" | <sequence id>, subscribed }`), by session or by `?t=<token>`. The rules:

- A token can only unsubscribe. Resubscribing needs a session (`canResubscribe` in the answer), because a link may be forwarded.
- Tokens never expire, and one token controls all of that person's marketing preferences, whatever sequence it came from.
- A suppressed person (bounce or complaint) cannot change anything, by link or by session: 403 `this address is suppressed`.
- The link is signed with `secret`, so rotating `secret` invalidates the links already sent. The built-in page posts to `appUrl` (default: the origin of Better Auth's `baseURL`), which must be one of Better Auth's trusted origins: Better Auth refuses the form's submit from any other.

### Consent

`canReceive` is one global condition, called for each email: return `false` to skip it (`not_eligible`); a throw or a timeout skips it too (`error`). Use it for your own consent store.

```ts
canReceive: async (user, { category }) => category === "transactional" || (await consent.has(user.id, "marketing")),
```

### Data you hold

- **Export**: `await auth.api.nudgeExportUser({ body: { userId } })` returns the person, their activity (event, first and last time, count), every send and their unsubscribes. Server-side only (no URL). The admin's People tab shows the same with the last 100 sends.
- **Retention**: `retention: "90d"` deletes send rows older than that after each run. It must be at least the longest step delay plus `grace` plus 1 day, or a key that still guards against a resend would go: startup throws and tells you the minimum. Without it, rows are kept forever.
- **Suppression**: `auth.api.nudgeSuppress({ body: { email, reason } })`, the bounce webhook, or the admin. A suppressed address receives nothing, transactional emails included, and cannot opt back in.
- **Deleting an account** deletes everything the plugin holds about it (activity, sends, unsubscribes), through the foreign keys of its tables (`onDelete: "cascade"`). That covers the plugin's tables only: your email provider keeps its own copies and logs of what it sent, and your own data and logs are yours to handle.

## Send window

Keep emails to daytime in the person's own time zone:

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

- **Batches**: candidates are evaluated 500 at a time, not all in memory.
- **One run at a time**: a run takes a lock. A second one, started while the first is working, does nothing and returns `locked: true`, so the daily budget is never exceeded by overlapping crons. The run refreshes its lock before each row, so only a lock left untouched for `maxRunMs` plus 60 s (a crashed run) is taken over. The lock needs the unique key on `nudgeSetting.sequence` (see [Create the tables](#quick-start)).
- **`maxRunMs`** (default 240000): past it, the run starts no new email, and reports `stoppedBy: "deadline"`; the next run picks up. Keep it under your platform's function limit. `maxPerRun` (default 200) is the circuit breaker: `tripped: true`, `stoppedBy: "maxPerRun"`.
- **Stuck sends**: a row left `claimed` by a run that died mid-send, older than 2 x `sendTimeoutMs` plus 60 s, is counted as `stuck` in the report and shown in the admin. It is never resent: the email may have left.

The report has `startedAt`, `durationMs`, `locked`, `tripped`, `stoppedBy`, `perSequence` (`sent`, `dryRun`, `failed`, `skipped` by reason, `error`), `stuck` and `purged`. `stuck` and `purged` are absent from a locked run and when counting or purging failed (the error is logged), never a false 0.

## Safety

The run never sends the same email twice and prefers a missed email to a duplicate.

- Only a `send` that throws is retried, up to 3 attempts, and not when the error carries `retryable: false`. So when the email may have gone out (a network error or a 5xx after the request left, with no idempotency key to dedupe the retry), throw `Object.assign(new Error("..."), { retryable: false })`: the row is failed for good. The built-in senders do this for you (see [Providers](#providers)).
- A `send` that times out (`sendTimeoutMs`, default 30 s), a process that crashes mid-send and a stuck `claimed` row are never retried.
- `send` receives an `idempotencyKey` (the row's key): pass it to your provider if it supports one.
- Unsubscribes and suppression are re-checked right before each send.

## Databases

Tested against Postgres (PGlite) and SQLite (Node's `node:sqlite`, Node 22.5 or later to run that suite; the plugin itself needs Node 20). MySQL and MongoDB go through the same Better Auth adapter calls but are not tested.

## API reference

**Exports** of `better-nudge`: `nudge`, `sequence`, `step`, `on`, `last`, `escapeHtml`, `parseDuration`, `nudgeSchema`, `ValidationError`, `validateSequences` and the types. `better-nudge/client`: `nudgeClient`. `better-nudge/providers`: the five senders and `resendWebhook`. `better-nudge/react`: `NudgeAdmin`, `NudgePreferences`, `defaultLabels`, `frLabels`; `better-nudge/react/styles.css`.

**`auth.api` (server only)**: `nudgeRun()`, `nudgeTrack`, `nudgeBackfill`, `nudgeExportUser`, `nudgeSuppress`.

**HTTP routes** under Better Auth's base path:

| Route | Who |
|---|---|
| `GET` or `POST /nudge/run` | Bearer `cronSecret` |
| `POST /nudge/track` | Signed-in user, `clientEvents` only |
| `GET /nudge/unsubscribe?t=`, `POST /nudge/unsubscribe?t=`, `POST /nudge/unsubscribe/choices?t=` | Signed token |
| `GET /nudge/preferences`, `POST /nudge/preferences/update` | Session or `?t=` token |
| `/nudge/admin/*` | `isAdmin` |

**Options**:

| Option | Default | What it does |
|---|---|---|
| `secret` | required, 32+ chars | HMAC key of the links in emails |
| `cronSecret` | none (route disabled) | Bearer token of `/nudge/run`, 16+ chars |
| `send` | required | Receives the email and `{ signal }`, returns `{ id? }` or throws |
| `from` | required | Sender |
| `sequences` | required | Array order is the budget priority |
| `render` | none | Turns a template's `react` into html (required for react templates) |
| `clientEvents` | none | Events the browser may send to `/nudge/track` |
| `grace` | `"48h"` | A step due for longer than this is never sent |
| `dailyBudget` | `1` | Marketing emails per person per rolling 24 h |
| `maxPerRun` | `200` | Circuit breaker |
| `maxRunMs` | `240000` | Deadline of a run, and its lock |
| `retention` | none (kept forever) | Age at which send rows are deleted |
| `sendTimeoutMs` | `30000` | `send` is abandoned after this, never retried |
| `callbackTimeoutMs` | `30000` | Limit for templates, stop functions, `stillEligible`, `candidates` |
| `canReceive` | none | Global consent condition |
| `sendWindow` | none | Hours emails may leave, in the person's time zone |
| `locale` | none | `(user) => string`, given to templates |
| `appUrl` | origin of `baseURL` | Base of the links; Better Auth refuses form posts from an origin it does not trust |
| `isAdmin` | `admin` among the comma-separated `user.role` | Guard of the admin routes |
| `unsubscribe` | `{ locale: "en" }` | `redirectTo` for your own page, `locale` `"en"` or `"fr"` of the built-in one |
| `testRecipient` | none | Sends every live email there (staging) |
| `schema` | none | Renames the plugin's tables or columns |

Without a Better Auth `baseURL`, `appUrl` is required: the run fails with `nudge needs appUrl or a Better Auth baseURL` otherwise.

Full, compiled samples: [`examples/next`](examples/next) (auth, vercel.json, admin, preferences and unsubscribe pages), [`examples/cloudflare`](examples/cloudflare), and one file per README snippet in [`examples/readme`](examples/readme).

## Limits

No broadcasts (one-off campaigns), no click or open tracking, one send window for all sequences, a bounce webhook for Resend only (others call `nudgeSuppress`), and MySQL and MongoDB are untested.

## License

MIT
