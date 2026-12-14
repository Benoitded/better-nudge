# better-nudge

**Reminder emails for [Better Auth](https://better-auth.com).** Write your sequences in code ("5 days after signup, unless they already searched"), call one URL on a schedule, and better-nudge sends the right email to the right person, once.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/admin-sequences-dark.png">
    <img src="docs/images/admin-sequences.png" alt="The better-nudge admin: each sequence with its last 30 days as daily bars, its sends, failures and mode" width="860">
  </picture>
</p>

|  |  |
|---|---|
| **Any provider** | Resend, Postmark, Cloudflare Email, SMTP, or your own function. No dependency added. |
| **Any host** | Vercel Schedules, a VPS crontab, GitHub Actions, Cloudflare Cron Triggers. |
| **Safe by default** | Starts in dry run. Never sends the same email twice. Never blasts your old users on the first deploy. |
| **GDPR ready** | One-click unsubscribe, a preferences page, bounce suppression, consent hook, export, retention. |
| **An admin included** | See what the next run will send, try each email with sample values or a real person's, look a person up, switch a sequence live. |

Better Auth 1.7 or later, Node 20 or later, any database Better Auth supports (tested on Postgres and SQLite, through the Kysely, Drizzle and Prisma adapters). The package is ESM; CommonJS code can `require()` it on Node 20.19+ or 22.12+.

**Contents**: [How it works](#how-it-works) · [Why not a hosted tool?](#why-not-a-hosted-tool) · [Quick start](#quick-start) · [Tables](#tables) · [Documentation](#documentation) · [Tested on](#tested-on) · [Limits](#limits)

## How it works

There is no per-user workflow to start, pause or cancel. Every run looks at the current state, works out which email is due for whom, and checks again right before sending. If someone does the thing you were nudging them toward, the email is simply no longer due.

```mermaid
flowchart LR
  cron["Your scheduler<br/>every 10 min"] -->|"GET /api/auth/nudge/run"| run["Run<br/>one at a time"]
  run --> due["For each sequence:<br/>whose step is due?"]
  due --> check{"Still due?<br/>stopped, unsubscribed,<br/>daily budget, hours"}
  check -->|no| skip["Skipped<br/>reason in the report"]
  check -->|yes| claim["Claim the send key<br/>unique in your database"]
  claim -->|dry_run| dry["Recorded, not sent"]
  claim -->|live| send["send() through<br/>your provider"]
```

A sequence `welcome` with two steps, `tips` at 5 days and `first-alert` at 10 days, that stops on `first_search`:

```
                day 0      day 2           day 3          day 5          day 10
Alice           signup ─────────────────────────────────── tips ───────── first-alert
Bob             signup ────────────────── first_search    (stopped, nothing sent)
Chloé           signup ─── unsubscribed                   (nothing sent)
Dan (old user)  signed up a year ago, before the install  (outside grace, nothing sent)
```

Each email is recorded under a key (`mode:sequence:step:user:anchor`) that your database keeps unique, so two overlapping runs, a retry or a redeploy can never send it twice.

## What you get

| | |
|---|---|
| **A sequence, open**: each step with its subject, its last 30 days and how many are due now.<br><br><img src="docs/images/admin-sequences-open.png" alt="Sequences tab with a row open on its steps, and the tooltip of one day's bar" width="420"> | **Emails**: a playground to render any step with sample values or a real person's, on desktop or phone.<br><br><picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/admin-emails-dark.png"><img src="docs/images/admin-emails.png" alt="Emails tab: the playground with editable sample values beside the rendered email, its values highlighted" width="420"></picture> |
| **Variables**: where each value lands in the email, by name.<br><br><img src="docs/images/admin-emails-variables.png" alt="Emails tab in Variables mode: each injected value shown as its name, such as {data.city}" width="420"> | **Next run**: what the next run would send, and why the others are skipped.<br><br><img src="docs/images/admin-plan.png" alt="Next run tab: per sequence the number of emails due and the skip reasons, then the list of emails due" width="420"> |
| **Sent**: the history by day, with the detail of each send.<br><br><img src="docs/images/admin-sent.png" alt="Sent tab: emails grouped by day, and the detail of a refused send with a button to suppress the address" width="420"> | **People**: one person's emails and what they receive, export and suppress.<br><br><img src="docs/images/admin-people.png" alt="People tab: one person's emails and their subscriptions with actions" width="420"> |
| **Preferences**: a component for your settings page, per sequence.<br><br><img src="docs/images/preferences.png" alt="The NudgePreferences component: a switch for all emails and one per sequence" width="420"> | **Unsubscribe page**: built in, one click from the email, in English or French.<br><br><picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/unsubscribe-page-dark.png"><img src="docs/images/unsubscribe-page.png" alt="The built-in unsubscribe page" width="320"></picture> |

## Why not a hosted tool?

Resend Automations, Loops or Customer.io are great when marketing owns the emails. better-nudge is for when the rules belong in your code:

| | better-nudge | Hosted lifecycle tool | Workflow engine (Inngest, Trigger.dev) |
|---|---|---|---|
| Where the truth lives | Your database, read at send time | A copy of your users, kept in sync | Your code, as one long-running workflow per user |
| "They already did it" | Checked right before sending | Only if you sent the event in time | You cancel the workflow yourself |
| Changing a delay | Edit the code; in-flight users follow | Edit in the dashboard | Running workflows keep the old one |
| Your data | Stays in your tables | Sent to the vendor | Stays with you |
| Cost | Your email provider only | Per contact or per run | Per run |
| Visual builder, broadcasts, open and click tracking | No | Yes | No |

Next to other libraries: [`@ingram-tech/nk-marketing`](https://github.com/ingram-technologies/nextkit) claims a key before sending and handles one-click unsubscribe, but you write the "who is due" query yourself; better-nudge declares the sequences, steps and stop rules and works out who is due. [Hogsend](https://github.com/dougwithseismic/hogsend) keeps lifecycle emails in your repo too, as a workflow engine (one long-running journey per user), the model in the last column above.

Nothing locks you in: it is MIT, its four tables are yours, and `send` is any function.

## Quick start

About 15 minutes. Tick each box.

- [ ] **Install.** Peers: `better-auth >=1.7.0 <2` (and its `@better-auth/core`); `react >=18` only for the admin and preferences components.

  ```bash
  npm install better-nudge
  ```

- [ ] **Write your first templates.** A template is a function that returns the email ([more in Sequences](docs/sequences.md#templates)):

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

- [ ] **Add the plugin.** Every step needs an explicit, stable `id` ([Sequences](docs/sequences.md)). Marketing steps need `canReceive`, your rule for who may receive them ([Consent](docs/gdpr.md#consent)).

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
        cronSecret: process.env.CRON_SECRET!, // 16 characters at least
        from: "Acme <hello@acme.com>",
        send: resend({ apiKey: process.env.RESEND_API_KEY! }),
        // Who may get marketing emails: here a consent box your signup form stores on the user (docs/gdpr.md).
        canReceive: (user) => user.marketingConsent === true,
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

  Marketing emails only go to verified addresses. The unsubscribe link and page are built in, and the links are signed with a key derived from Better Auth's secret: nothing to set. Another provider? See [Providers](docs/providers.md).

- [ ] **Create the tables** with the Better Auth CLI, on Node 22 or later, against a local or empty database ([Tables](docs/tables.md)):

  ```bash
  npx auth@latest generate   # writes the schema for your ORM
  npx auth@latest migrate    # or applies it directly (Kysely adapter)
  ```

  Not the old `@better-auth/cli` (1.4): it drops the plugin's indexes, and the no-duplicate guarantee relies on the unique keys.

- [ ] **Index `user.createdAt` yourself** if a sequence starts on `signup`: every run scans that column. The plugin never touches Better Auth's own tables, so this index is yours to name and build at a quiet moment ([benchmarks](docs/benchmarks.md)).

  ```sql
  -- Postgres: CONCURRENTLY keeps signups going while it builds (run it outside a transaction)
  CREATE INDEX CONCURRENTLY IF NOT EXISTS "user_createdAt_idx" ON "user" ("createdAt");
  ```

  SQLite, MySQL, MongoDB, Drizzle and Prisma: see [Tables](docs/tables.md#index-usercreatedat).

- [ ] **Set the environment variables.**

  | Variable | What | How |
  |---|---|---|
  | `CRON_SECRET` | Opens the cron route. 16+ characters. | `openssl rand -base64 32` |
  | `RESEND_API_KEY` (or your provider's) | Sends the emails. | From your provider |
  | `BETTER_AUTH_URL` | Better Auth's base URL, where the links in emails point. Or pass `appUrl`. | Your public https URL |
  | `BETTER_AUTH_SECRET` | Already set for Better Auth (32+ characters, not its public default). The links in emails are signed with a key derived from it. Rotate it the versioned way (`BETTER_AUTH_SECRETS`) and the links already sent keep working. | `openssl rand -base64 32` |
  | `NUDGE_SECRET` (optional) | Pass it as `secret` (32+ characters) to sign the links with a key of their own, independent of Better Auth's secrets. | `openssl rand -base64 32` |

  better-nudge never takes Better Auth down. When Better Auth's secret is unusable for links (missing, under 32 characters, or its public default) and `secret` is not set, sign-in keeps working and better-nudge turns itself off: one `console.error` at startup saying what to set, then 503 `NUDGE_DISABLED` on runs, previews and email links. Activity is still recorded.

- [ ] **Schedule the run** every 5 to 15 minutes ([Cron](docs/cron.md) for a VPS, GitHub Actions or Cloudflare). On Vercel, with [Schedules](https://vercel.com/docs/schedules) in `vercel.json` (Vercel sends `Authorization: Bearer $CRON_SECRET` by itself):

  ```json
  { "schedules": { "nudge": { "schedule": "*/15 * * * *", "path": "/api/auth/nudge/run" } } }
  ```

- [ ] **Add the client and mount the admin** behind your own admin guard ([Admin](docs/admin.md)):

  ```ts
  // auth-client.ts
  import { createAuthClient } from "better-auth/react";
  import { nudgeClient } from "better-nudge/client";

  export const authClient = createAuthClient({ plugins: [nudgeClient()] });
  ```

  ```tsx
  // app/admin/nudge/page.tsx
  import { NudgeAdmin } from "better-nudge/react";
  import "better-nudge/react/styles.css";
  import { authClient } from "../../../auth-client";

  export default function Page() {
    return <NudgeAdmin client={authClient} />;
  }
  ```

- [ ] **Watch it in dry run.** Every sequence starts in `dry_run`: runs record what they would send and send nothing. Open the admin page, read the plan and the previews, then switch each sequence to live there.

- [ ] **Point your coding agent at the docs.** Add this line to your project's `AGENTS.md` (or `CLAUDE.md`): "For better-nudge, read node_modules/better-nudge/docs/ before writing code." Or install the skill: `npx skills add Benoitded/better-nudge`.

Then record what your users do, with `authClient.nudge.track({ event: "search" })` in the browser (only the events in `clientEvents`) or `auth.api.nudgeTrack` on the server ([Events](docs/sequences.md#events)).

## Tables

The plugin adds four tables to your database and never changes Better Auth's own:

- `nudgeActivity`: what each person (or organization) did, first and last time, and how often.
- `nudgeSend`: every email, sent, recorded in dry run or failed, under a unique key that prevents a second send.
- `nudgeSetting`: the mode an admin chose for each sequence, and the run lock.
- `nudgeUnsubscribe`: each opt-out, and the suppressed addresses (bounces, complaints).

Deleting an account deletes its rows. Send rows and old activity data are purged after 365 days by default. Columns, indexes and retention: [Tables](docs/tables.md).

## Documentation

The full docs ship with the package, in `node_modules/better-nudge/docs/`, so they match the version you installed.

| Page | What |
|---|---|
| [Sequences](docs/sequences.md) | Anchors, steps, stop rules, categories, budget, modes, `candidates` and `ref` (one email per object, such as an invoice), events, templates |
| [Organizations](docs/organizations.md) | Sequences about a workspace, with Better Auth's organization plugin |
| [Providers](docs/providers.md) | Resend, Postmark, Cloudflare, SMTP, your own function, bounces |
| [Cron](docs/cron.md) | Scheduling the run, and its report |
| [Admin](docs/admin.md) | The admin, who may open it, theming, the headless hooks |
| [Preferences and GDPR](docs/gdpr.md) | Consent, unsubscribe, preferences, export, retention, suppression |
| [Tables](docs/tables.md) | Every table, column and index |
| [Operations](docs/operations.md) | Send window, scaling, the run lock, safety, rate limits, databases |
| [API reference](docs/api.md) | Exports, routes, error codes (`{ message, code }`), every option |

Compiled samples: [`examples/next`](examples/next), [`examples/cloudflare`](examples/cloudflare), and one file per docs snippet in [`examples/readme`](examples/readme).

## Tested on

- Better Auth 1.7.0 to 1.7.7: CI runs the suite on 1.7.0 and on the latest 1.x.
- Postgres (PGlite) and SQLite (`node:sqlite`), through Better Auth's Kysely, Drizzle and Prisma adapters. MySQL and MongoDB go through the same adapter calls but are not tested.
- Node 20 and later. ESM, with `require()` working on Node 20.19+ and 22.12+.
- Packaging checked by `publint`, `@arethetypeswrong/cli` and a `require()` smoke test on every build.

## Limits

No broadcasts (one-off campaigns), no click or open tracking, one send window for all sequences, a bounce webhook for Resend only (others call `nudgeSuppress`), MySQL and MongoDB are untested. Organizations need Better Auth's organization plugin (teams are not built in), and the admin has no lookup by organization.

## License

MIT
