# better-nudge

Reminder emails for [Better Auth](https://better-auth.com), by reconciliation. On every run the engine looks at the current state, works out which email is due and re-checks right before sending, so there is no per-user workflow to start or cancel: if the person comes back, their anchor moves and the email is no longer due.

It never sends the same email twice, never nudges someone who already did the thing, never blasts your old users on the first deploy, and starts in dry run so you see what would go out before anything does.

## Install

```bash
npm install better-nudge
```

Peers: `better-auth >=1.7.0 <2`. Optional: `react >=18` (the admin).

## Quick start

The examples in this README and in [`examples/next`](examples/next) are untyped samples: `resend`, `tips`, `createAlert` and `weMissYou` stand for your own provider client and templates.

```ts
// auth.ts
import { betterAuth } from "better-auth";
import { escapeHtml, last, nudge, on, sequence, step, type Template } from "better-nudge";

export const auth = betterAuth({
  // ...
  plugins: [
    nudge({
      secret: process.env.NUDGE_SECRET!, // 32 characters at least
      from: "Acme <hello@acme.com>",
      send: async ({ idempotencyKey, ...email }) => {
        // any provider; pass idempotencyKey through (Resend dedupes on it)
        const { data, error } = await resend.emails.send(email, { idempotencyKey });
        if (error) throw new Error(error.message);
        return { id: data?.id };
      },
      sequences: [
        sequence("welcome", {
          start: on("signup"),
          steps: [step("5d", { template: tips }), step("10d", { template: createAlert })],
          stopWhen: on("first_search"),
          // Sequences reach unverified addresses unless you say otherwise.
          stillEligible: ({ user }) => user.emailVerified === true,
        }),
        sequence("search_paused", {
          start: last("search"),
          steps: [step("10d", { template: weMissYou })],
        }),
      ],
    }),
  ],
});
```

```ts
// client: authClient = createAuthClient({ plugins: [nudgeClient()] }), from "better-nudge/client"
await authClient.nudge.track({ event: "search" }); // the signed-in user, from the browser

// server, where the action happens
await auth.api.nudgeTrack({ body: { userId, event: "search", data: { city: "Lyon" } } });
```

A template is a function that returns the email. Escape anything the user typed (a name, a city) before putting it in `html`:

```ts
const tips: Template = ({ user, unsubscribeUrl, appUrl }) => ({
  subject: `${user.name ?? "Hi"}, three tips to get started`,
  html: `<p>Hi ${escapeHtml(user.name ?? "")},</p><p>...</p><a href="${unsubscribeUrl}">Unsubscribe</a>`,
  text: "...",
});
```

The context is `{ user, data, sequence, step, anchor, locale, unsubscribeUrl, appUrl, signal }`, where `step` is the step id. Return `react` (instead of `html`) and pass a `render` option (for example `render` from `@react-email/render`): the plugin turns the node into html, and you give `text` yourself. `signal` aborts when the template or the send times out; `send(email, { signal })` receives it too. A template may also return `replyTo` and `tags`, forwarded to `send`. `unsubscribeUrl` is set for `marketing` steps; put it in the body, the `List-Unsubscribe` headers are added for you.

Then run it on a schedule (see [Cron](#cron)) and watch the plan in the [admin](#admin).

## Concepts

- **Anchor**: the moment a step's delay counts from. `on("event")` anchors on the first time the event happened, `last("event")` on the latest. `signup` is read from `user.createdAt`; `login` (every new session) and `email_verified` are recorded by the plugin itself. Anything else you record with `track`.
- **Steps**: `step("36h" | "5d" | "2w", { id?, template, category?, preview? })`, in increasing delay order. Only the latest step that is due is sent: after a 10 day gap you get day 10, not day 5 then day 10. A step's id defaults to its delay (`"5d"`) and must be unique in its sequence; give two steps with the same delay their own `id`.
- **Dedupe key**: one email is `mode:sequence:step:user:anchor`. Inserting or removing a step does not resend the others, but sequence ids and step ids are part of the key: renaming one (or changing a delay that serves as the id) resends that step to everyone still in its grace window.
- **Grace** (default `"48h"`): a step due for longer than this is never sent. This is what prevents a blast to old users the first time you deploy. For history older than the plugin, call `auth.api.nudgeBackfill` once so `stopWhen` knows what happened before install:

  ```ts
  await auth.api.nudgeBackfill({
    body: { event: "first_search", rows: [{ userId, firstAt: new Date("2025-03-01"), lastAt: new Date("2025-06-01"), count: 4 }] },
  });
  ```

  `login` and `email_verified` are only recorded from the install on (a verified user who later edits their profile records nothing). If a sequence starts or stops on them, backfill them from Better Auth's own tables when you adopt the plugin:

  ```ts
  // one row per user: their first and last session, and when they were verified (updatedAt is the closest you have)
  const sessions = await db.selectFrom("session").select(["userId"]).select((eb) => [
    eb.fn.min("createdAt").as("firstAt"), eb.fn.max("createdAt").as("lastAt"), eb.fn.countAll().as("count"),
  ]).groupBy("userId").execute();
  await auth.api.nudgeBackfill({ body: { event: "login", rows: sessions.map((r) => ({ ...r, count: Number(r.count) })) } });

  const verified = await db.selectFrom("user").select(["id as userId", "updatedAt"]).where("emailVerified", "=", true).execute();
  await auth.api.nudgeBackfill({
    body: { event: "email_verified", rows: verified.map((r) => ({ userId: r.userId, firstAt: r.updatedAt, lastAt: r.updatedAt })) },
  });
  ```
- **stopWhen**: `on("event")` stops the sequence when the event happened after the anchor, or a function `({ userId, anchor, data, user }) => boolean | Promise<boolean>`. Pass an array to combine them (any one stops).
- **Categories**: `"marketing"` (default) has the unsubscribe link and headers, honours opt-outs and counts against the budget. `"transactional"` has none of that, for things like "confirm your email".
- **Budget**: `dailyBudget` (default 1) marketing emails per person over a rolling 24 hours. Sequences earlier in the array win. A step held back by the budget is retried by the next run until its grace expires.
- **Modes**: each sequence is `"off"`, `"dry_run"` or `"live"`. The default is `"dry_run"`: the run records what it would send and sends nothing. Start every sequence there, check the plan and the preview in the admin, then flip it to live from the admin. The admin's choice overrides the `mode` in code.

The run never sends the same email twice and prefers a missed email to a duplicate. Only a `send` that throws is retried, up to 3 attempts, so make `send` throw only when the provider definitely refused the email: if it may have gone out (a network error after the request left), return instead, or a retry may duplicate it on a provider without idempotency. A `send` that times out (`sendTimeoutMs`, default 30 s) or a process that crashes mid-send is never retried. `send` receives an `idempotencyKey`: pass it to your provider if it supports one.

Your own callbacks (templates, stop functions, `stillEligible`, `candidates`) are bounded by `callbackTimeoutMs` (default 30 s): a template that hangs fails its email, a stop function or `stillEligible` that hangs or throws skips that person (`error`), a `candidates` that hangs fails its sequence for that run.

## Escape hatch

When "who is eligible" lives in another system, use `candidates` instead of `start`, and `stillEligible` for a last check right before sending:

```ts
sequence("unpaid_invoice", {
  candidates: async ({ now, window }) => {
    const rows = await billing.unpaidBetween(window.from, window.to);
    return rows.map((r) => ({ userId: r.userId, anchor: r.dueAt, data: { invoice: r.number } }));
  },
  steps: [step("3d", { template: invoiceReminder, category: "transactional" })],
  stillEligible: async ({ data }) => !(await billing.isPaid(data.invoice as string)),
});
```

`candidates` may over-select, the engine filters. The `anchor` may be a `Date`, an ISO string or a timestamp; a row without a string `userId` or a valid anchor is skipped (`error`) with a warning. The `anchor` must be stable from one run to the next (never `new Date()`): it is part of the dedupe key, and an anchor in the future or within a second of now is refused with a warning. A step already sent after its anchor is not sent again, which also covers an anchor that drifts with `now`.

## Migrations

The plugin adds four tables: `nudgeActivity`, `nudgeSend`, `nudgeSetting`, `nudgeUnsubscribe`. Generate them with the Better Auth CLI:

```bash
npx @better-auth/cli generate   # or: npx @better-auth/cli migrate
```

Without the CLI, take the exact tables and columns from `nudgeSchema` (exported from `better-nudge`) and write the migration for your database by hand. `nudgeSend` and `nudgeActivity` carry unique keys: keep them, the no-duplicate guarantee relies on them. If the index on `nudgeSend.key` is missing, the run notices the twin row after its claim, sends neither and logs an error.

Rename tables or columns like with any Better Auth plugin: `nudge({ schema: { nudgeSend: { modelName: "nudge_sends" } }, /* ... */ })`.

A `signup` sequence scans `user.createdAt` on every run: on a large user table, add an index on it.

## Cron

`POST /api/auth/nudge/run` with `Authorization: Bearer $NUDGE_SECRET` runs every sequence and returns a report. Call it every 5 to 15 minutes. Several runs in parallel are safe as long as `nudgeSend.key` has its unique index (Better Auth's migrations create it; a hand-written schema must keep it).

- **Vercel**: a cron sends `GET` with `Authorization: Bearer $CRON_SECRET`. Add a route that checks it and calls the plugin, see [`examples/next`](examples/next/app/api/cron/nudge/route.ts), and `{ "crons": [{ "path": "/api/cron/nudge", "schedule": "*/10 * * * *" }] }` in `vercel.json`.
- **Coolify / any server**: a scheduled task running
  `curl -fsS -X POST -H "Authorization: Bearer $NUDGE_SECRET" -H "Content-Type: application/json" -d '{}' https://app.example.com/api/auth/nudge/run`
- **GitHub Actions**: a workflow on `schedule: [{ cron: "*/10 * * * *" }]` with the same `curl` (Better Auth answers 415 to a POST without a JSON body), the secret in `secrets.NUDGE_SECRET`.
- **From your own code**: `await auth.api.nudgeRun({ headers: new Headers({ authorization: "Bearer <secret>" }) })`. The header is required there too.

## Admin

```tsx
import { NudgeAdmin } from "better-nudge/react";
import "better-nudge/react/styles.css";

export default function Page() {
  return <NudgeAdmin client={authClient} />;
}
```

Three tabs, kept in `?nudgeTab=`: **Sequences** (mode of each, steps, 7 and 30 day counts, an email preview, "Send me a test"), **Next run** (the read-only plan: per sequence how many are due and why the others are skipped, then the first 500 emails due, dry-run ones labelled) and **Sent** (the history, filterable). It needs `nudgeClient()` on your auth client. A test send renders with the chosen user's data but its unsubscribe link is yours.

Mount it behind your own admin guard; the routes check `isAdmin` as well. By default `isAdmin` is `user.role === "admin"`. If your roles are another shape (a string like `"user,admin"`, another table), pass your own:

```ts
nudge({ isAdmin: (user) => String(user.role).split(",").includes("admin"), /* ... */ });
```

Styling is one stylesheet with `nudge-` prefixed classes and CSS variables you can override on `:root` or `.nudge-admin`: `--nudge-accent`, `--nudge-bg`, `--nudge-fg`, `--nudge-muted`, `--nudge-border`, `--nudge-radius`, `--nudge-font`. It follows the OS color scheme. Every string is English and replaceable with the `labels` prop (`<NudgeAdmin client={authClient} labels={{ sends: "Envoyés" }} />`, defaults in `defaultLabels`).

## Unsubscribe

Every marketing email carries a signed link and the `List-Unsubscribe` / `List-Unsubscribe-Post` headers (one click, RFC 8058). The link opens a confirmation page with one button, which unsubscribes from that sequence, and an optional "Unsubscribe from all emails" checkbox. The mail client's own unsubscribe button cannot ask, so it unsubscribes from all marketing emails. Transactional steps are never affected. Set `unsubscribe.redirectTo` to land on your own page instead (the token is added as `t`, any query string you put in `redirectTo` is kept).

The link is signed with `secret`, so rotating `secret` invalidates the links already sent. The form on the page posts to `appUrl` (default: the origin of Better Auth's `baseURL`), which must be one of Better Auth's trusted origins, or a signed-in recipient's submit is refused.

## Staging

Set `testRecipient` and every live send goes to that address instead of the user's. Use it on staging with a copy of production data.

## Options

| Option | Default | What it does |
|---|---|---|
| `secret` | required, 32+ chars | Bearer token of `/nudge/run`, HMAC key of the unsubscribe links |
| `send` | required | Receives `{ from, to, subject, html, text, headers, idempotencyKey }`, returns `{ id? }` or throws |
| `from` | required | Sender |
| `sequences` | required | Array order is the budget priority |
| `grace` | `"48h"` | A step due for longer than this is never sent |
| `dailyBudget` | `1` | Marketing emails per person per rolling 24 h |
| `maxPerRun` | `200` | Circuit breaker: the run stops and reports `tripped: true`, `stoppedBy: "maxPerRun"` |
| `maxRunMs` | `240000` | Past this the run starts no new email and reports `stoppedBy: "deadline"`; one run at a time, a lock older than this plus 60 s is taken over |
| `retention` | none (kept forever) | Send rows older than this are deleted after each run; at least the longest step plus `grace` plus 1 day |
| `sendTimeoutMs` | `30000` | `send` is abandoned after this and the row is marked failed, never retried |
| `callbackTimeoutMs` | `30000` | Limit for templates, stop functions, `stillEligible` and `candidates` |
| `locale` | none | `(user) => string`, given to templates |
| `appUrl` | origin of `baseURL` | Base of the links (unsubscribe); must be a trusted origin |
| `isAdmin` | `user.role === "admin"` | Guard of the admin routes |
| `unsubscribe.redirectTo` | built-in page | Where the person lands after the link |
| `testRecipient` | none | Sends every live email there (staging) |
| `schema` | none | Renames the plugin's tables or columns |

Per sequence: `start`, `candidates`, `steps`, `stopWhen`, `stillEligible`, `mode` (`"dry_run"`). Per step: `id` (its delay), `template`, `category` (`"marketing"`), `preview`. Sequence ids, step ids and event names match `/^[a-z0-9][a-z0-9_.-]{0,63}$/` (a sequence cannot be called `all`), and the plugin throws at startup otherwise. Without a Better Auth `baseURL`, `appUrl` is required: the run fails with `nudge needs appUrl or a Better Auth baseURL` otherwise.

## Limits (v1)

No broadcasts (one-off campaigns), no click or open tracking, no bounce webhooks, no time zones or send hours, and the admin's relative times are in English.

## License

MIT
