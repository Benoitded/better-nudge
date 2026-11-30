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

**Contents**: [How it works](#how-it-works) · [Why not a hosted tool?](#why-not-a-hosted-tool) · [Quick start](#quick-start) · [Cron](#cron) · [Admin](#admin) · [Bring your own UI](#bring-your-own-ui) · [Concepts](#concepts) · [Sequences](#sequences) · [Organizations](#organizations) · [Providers](#providers) · [Preferences and GDPR](#preferences-and-gdpr) · [Send window](#send-window) · [Scaling](#scaling) · [Safety](#safety) · [API reference](#api-reference)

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

Nothing locks you in: it is MIT, its four tables are yours, and `send` is any function.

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

  Marketing emails only go to verified addresses (see [Concepts](#concepts)). The links in emails are signed with a key derived from Better Auth's secret: nothing to set. Another provider? See [Providers](#providers).

- [ ] **Create the tables.** The plugin adds four (`nudgeActivity`, `nudgeSend`, `nudgeSetting`, `nudgeUnsubscribe`). Use the Better Auth 1.7 CLI:

  ```bash
  npx auth@latest generate   # writes the schema for your ORM
  npx auth@latest migrate    # or applies it directly (Kysely adapter)
  ```

  Run the CLI on Node 22 or later (it crashes on Node 20). It loads your auth config, so it may connect to the database your environment points to: run it with a local or empty database URL. Without the CLI, your ORM's schema tools work too (Better Auth's Drizzle and Prisma schema generators, or the tables from `nudgeSchema`).

  Do not use the old `@better-auth/cli` (1.4): it drops the plugin's indexes, and the no-duplicate guarantee relies on the unique keys. Without the CLI, take the tables from `nudgeSchema` (exported from `better-nudge`) and keep the unique keys; if the one on `nudgeSend.key` is missing the run notices the twin row after its claim, sends neither and logs an error. Without the one on `nudgeSetting.sequence` the run lock is not exclusive: two overlapping runs may both evaluate, and the daily budget is no longer guaranteed. Rename tables like with any Better Auth plugin: `nudge({ schema: { nudgeSend: { modelName: "nudge_sends" } } })` (see [`examples/readme/options.ts`](examples/readme/options.ts)).

- [ ] **Index `user.createdAt` yourself** if a sequence starts on `signup`: it scans that column on every run. The plugin does not add this index, because `user` is your table: an index there is yours to name and to build at a quiet moment. On SQLite it made the scan 4 times faster at 100,000 users; Postgres uses it while the window (longest step plus grace) holds a small share of your users, and otherwise walks the primary key, once per run ([docs/benchmarks.md](docs/benchmarks.md)).

  ```sql
  -- Postgres: CONCURRENTLY keeps signups and updates going while it builds (run it outside a transaction)
  CREATE INDEX CONCURRENTLY IF NOT EXISTS "user_createdAt_idx" ON "user" ("createdAt");
  -- SQLite
  CREATE INDEX IF NOT EXISTS "user_createdAt_idx" ON "user" ("createdAt");
  -- MySQL (InnoDB builds it online)
  CREATE INDEX `user_createdAt_idx` ON `user` (`createdAt`);
  ```

  Your column may be `created_at`: use the name in your schema. MongoDB: `db.user.createIndex({ createdAt: 1 })`. With an ORM, declare it in your schema so its migrations know about it:

  ```ts
  // Drizzle: the third argument of your user table
  export const user = pgTable("user", { /* your columns */ }, (table) => [index("user_createdAt_idx").on(table.createdAt)]);
  ```

  ```prisma
  // Prisma: in your User model
  @@index([createdAt], map: "user_createdAt_idx")
  ```

  On a large Postgres table, make the migration your ORM generates use `CREATE INDEX CONCURRENTLY` (outside a transaction), or create the index by hand first with the statement above.

- [ ] **Set the environment variables.**

  | Variable | What | How |
  |---|---|---|
  | `CRON_SECRET` | Opens the cron route. 16+ characters. | `openssl rand -base64 32` |
  | `RESEND_API_KEY` (or your provider's) | Sends the emails. | From your provider |
  | `BETTER_AUTH_URL` | Better Auth's base URL, where the links in emails point. Or pass `appUrl`. | Your public https URL |
  | `BETTER_AUTH_SECRET` | Already set for Better Auth (32+ characters, not its public default). The links in emails are signed with a key derived from it. Rotate it the versioned way (`BETTER_AUTH_SECRETS` or `secrets`) and the links already sent keep working while their secret stays listed; replacing it outright invalidates them. | `openssl rand -base64 32` |
  | `NUDGE_SECRET` (optional) | Pass it as `secret` (32+ characters) to sign the links with a key of their own: they then ignore Better Auth's secrets entirely, and changing `NUDGE_SECRET` breaks them instead. | `openssl rand -base64 32` |

  better-nudge never takes Better Auth down. When `secret` is not set and Better Auth's secret is unusable for links (missing, under 32 characters, or Better Auth's public default), sign-in and every other Better Auth route keep working, and better-nudge turns its own features off: it logs one `console.error` at startup saying what to set, and until you fix it the cron route, `auth.api.nudgeRun()`, the admin's plan, preview and test send, and every email link (unsubscribe page, preferences by `?t=`) answer 503 `{ error, code: "NUDGE_DISABLED" }`. Activity (`signup`, `login`, `nudgeTrack`) is still recorded, so the sequences pick up where they should once the secret is set. The same applies to an organization sequence without the organization plugin. A `secret` you pass yourself that is too short is a code error: `nudge()` throws at once.

- [ ] **Schedule the run**, every 5 to 15 minutes (see [Cron](#cron) for a VPS, GitHub Actions or Cloudflare). On Vercel, with [Schedules](https://vercel.com/docs/schedules) in `vercel.json`:

  ```json
  { "schedules": { "nudge": { "schedule": "*/15 * * * *", "path": "/api/auth/nudge/run" } } }
  ```

  Vercel sends `Authorization: Bearer $CRON_SECRET` by itself. Every 15 minutes is the shortest interval on the Hobby plan; Pro can go to `*/5`. The legacy `crons` key runs only once a day on Hobby and fails the deploy with anything more frequent.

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

A template is a function that returns the email. Escape every value you put in `html` with `escapeHtml` by default, not only what you know a person typed: `user.name`, `organization.name` and `data` (recorded by `track`, from the browser too) all come from users.

```ts
import { escapeHtml, type Template } from "better-nudge";

export const tips: Template = ({ user, unsubscribeUrl, appUrl }) => ({
  subject: `${user.name ?? "Hi"}, three tips to get started`,
  html: `<p>Hi ${escapeHtml(user.name ?? "")},</p><a href="${appUrl}">Open the app</a><a href="${unsubscribeUrl}">Unsubscribe</a>`,
  text: `Open the app: ${appUrl}\nUnsubscribe: ${unsubscribeUrl}`,
});
```

The context is `{ user, organization, data, sequence, step, anchor, locale, unsubscribeUrl, appUrl, signal }`, where `organization` is set for [organization sequences](#organizations) only, `step` is the step id and `signal` aborts when the template times out. A template may also return `replyTo` and `tags`, forwarded to `send`. `unsubscribeUrl` is set for `marketing` steps: put it in the body (the `List-Unsubscribe` headers are added for you).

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

// For an organization (see Organizations): on the server, or from the browser for a member of it.
await auth.api.nudgeTrack({ body: { organizationId: "org_1", event: "render" } });
await authClient.nudge.track({ event: "render", organizationId: "org_1" });
```

`clientEvents: ["search"]` is the allowlist for the browser route; any other event answers 403, `login` and `email_verified` can never be sent from a browser, and `data` is capped at 4 KB of JSON. The server call has no such limits. `authClient` is `createAuthClient({ plugins: [nudgeClient()] })`, with `nudgeClient` from `better-nudge/client`.

## Cron

`GET` or `POST /api/auth/nudge/run` with `Authorization: Bearer <cronSecret>` runs every sequence and returns a report. No body is needed. Without `cronSecret` the route answers 401 `cron route disabled: set cronSecret`. `cronSecret` is separate from the link key: the cron credential can be rotated at will, the key that signs emails cannot.

- **Vercel**: a `schedules` entry in `vercel.json` as above, and `cronSecret` set to the project's `CRON_SECRET` (16+ characters, no trailing newline). Vercel reads `CRON_SECRET` when a deployment goes live, so redeploy after changing it. Hobby: every 15 minutes at most with Schedules, once a day with the legacy `crons` (then a daily run still works within the default 48h `grace`, but `sendWindow` is hit or miss: Hobby fires anywhere in the hour).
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

Five tabs, kept in `?nudgeTab=`, and on the right how many emails the next run would send (live sequences only). That count, "stopped now" and the steps' "due now" come from the plan, which evaluates every sequence: it loads only once the Sequences or Next run tab is shown, is shared by both, and loads again once after a mode change, however many changes come in meanwhile.

- **Sequences**: one sentence on the last 30 days (emails sent, dry runs, how many due now are held back because the person already acted, unsubscribes), then a ledger: per sequence a bar per day for the last 30 days (hover one for its date and counts), sent, **stopped now**, failed, and the mode as a dot and a word that opens a menu (Off, Dry run, Live, one line of help each; going live asks first). A row opens on its steps: day, subject (rendered with the sample values when the row first opens, then kept for the session), sent, how many the next run would send (live) or record (dry run), failed, "Preview" (opens the Emails tab on it) and "Send test", then where the sequence starts, what stops it and who it writes to.
- **Emails**: every step in a playground (`?nudgeTab=emails&email=<sequence>.<step>` links to one). Render it with **sample values** (the step's `preview`, each field editable: the name, the string fields of `user` and `data` under their `labels` or their key in words, the organization) or for **a real person** found by email (their own user fields and start-event data only, never the step's samples: a field they lack shows the template's fallback), in a language, on a desktop or phone width; **Values** highlights each injected value, **Variables** shows its name (`{user.name}`, `{user.prenom}`, `{data.city}`, `{organization.name}`, `{unsubscribeUrl}`). "Send me a test" sends the same render to you; it waits while you type and while the preview renders, so the test is what the screen shows.
- **Next run**: the read-only plan: how many are due live and in dry run, per sequence how many are due and why the others are skipped, then the first 500 emails due.
- **Sent**: the history by day, searchable by address, filtered by sequence and by status (each with its count, stuck included). A send opens beside the list (Escape closes it): what it means (a refused address can be suppressed from there; a stuck one is explained), its provider id, attempts and a timeline read from its row. A send cut short before its template rendered has no stored subject, and says so.
- **People**: look one person up by email: their last 100 emails (stuck ones marked) and, sequence by sequence, whether they receive it, with Unsubscribe or Resubscribe; "Unsubscribe from all", "Suppress" and "Lift suppression", each after an inline confirmation, and a JSON export of that admin view, last 100 emails only: for a full access request use `auth.api.nudgeExportUser`.

It needs `nudgeClient()` on your auth client. A test send renders with the chosen values but its unsubscribe link is yours. Every number is one the plugin stores or computes now: skips are not stored, so "stopped now" is the next run's count, not a history. The daily bars are the server's 30 UTC days; they are read from at most 10,000 rows per sequence over the 30 days (not per day), the newest first, so past that the older days show as not counted rather than short, and the 30 day totals are then counted apart.

Sample values come from the step's `preview` option:

```ts
step("10d", {
  id: "miss-you",
  template: missYou,
  // The playground offers one field per string of `data`; list every field the template reads.
  preview: {
    name: "Sam",
    locale: "fr",
    // Your own user fields (Better Auth's additionalFields), read as ctx.user.prenom.
    user: { prenom: "Camille" },
    data: { city: "Lyon", trialEnds: "2026-12-01" },
    // Optional: a field's label in the playground (default: its key in words, "Trial ends").
    labels: { city: "City of the search", prenom: "First name" },
    organization: { name: "Rivera Lab" },
  },
});
```

Variables mode renders the email a second time with a marker in place of each string value, then finds each marker in the output; no template is parsed or evaluated. A value is found as is, HTML-escaped or URL-encoded. Only string values in the text are highlighted: a value inside an attribute (a link's `href`) or a `title`, `style`, `script` or `textarea` element stays as it is, and numbers, dates and other non-strings are never marked. One the template changes (cuts to a first name, upper-cases, reformats) cannot be located: that field then shows unhighlighted, with a note, rather than a guess. A template that throws on a marker (`new URL(data.link)`) still previews, unhighlighted. Every string field of the user is marked but its `id`, so a template that branches on one (`user.role === "pro"`) previews unhighlighted too.

`user` sets the recipient's other fields in the preview, merged over yours (the admin's); `id` and `email` always stay yours, so a test still comes to you. A template that attaches its logo inline (`<img src="cid:logo">` and an attachment your `send` adds) shows a broken image in the preview, which has no attachment: map each content id to a URL with `previewAssets` ([`examples/readme/options.ts`](examples/readme/options.ts)). It changes the preview's html only, never what is sent, test sends included:

```ts
nudge({
  // ...
  previewAssets: { logo: "https://example.com/logo.png" },
  // or a function: (id) => `https://example.com/email/${id}.png`
});
```

Mount it behind your own admin guard; the routes check `isAdmin` as well. By default `isAdmin` splits `user.role` on commas (how Better Auth's admin plugin stores several roles) and looks for `admin`, so `"user, admin"` passes; pass your own for anything else: `nudge({ isAdmin: (user) => user.role === "owner" })` (see [`examples/readme/options.ts`](examples/readme/options.ts)).

The admin and the preferences component speak French with `locale="fr"` or `labels={frLabels}`, and any string is replaceable with `labels`:

```tsx
<NudgeAdmin client={authClient} locale="fr" labels={{ ...frLabels, sends: "Envoyés" }} />
```

`labelValueSeparator` joins a label and its value wherever the admin writes both ("Sent: 3" in a stacked row, the accessible names): `": "` in English, `"\u202f: "` in French (a narrow no-break space before the colon).

Styling is one stylesheet with `nudge-` prefixed classes and CSS variables you can override on `:root` or `.nudge-admin`: `--nudge-accent`, `--nudge-bg`, `--nudge-fg`, `--nudge-muted`, `--nudge-border`, `--nudge-radius`, `--nudge-font`, `--nudge-mono`, `--nudge-success`, `--nudge-danger`, `--nudge-warning` (stuck sends), `--nudge-mark` and `--nudge-var-fg` / `--nudge-var-bg` (the highlighted values and variable names of the Emails tab). The email frame reads them from the admin (`--nudge-mono` included, for the variable names), with `--nudge-fg` as the text of a highlighted value, so the marks follow the scheme; under `unstyled` the frame gets no highlight style.

Dark mode follows, from the closest: the component's `colorScheme` prop (`"light"`, `"dark"`, or `"system"`, the default), then your app's own theme on an ancestor (`data-theme="dark"` or `"light"`, or a `.dark` or `.light` class, as next-themes and Tailwind set on `<html>`), then the OS. So a manual theme toggle needs no remapping; to pin one look whatever the page does, pass `<NudgeAdmin client={authClient} colorScheme="dark" />` (every component takes the prop). Under a pinned scheme or a theme class below `<html>`, set your variable overrides on `.nudge-admin` / `.nudge-prefs` rather than `:root`. The built-in unsubscribe page has no app around it and follows the OS.

Each tab is also a component of its own, with the same props as `NudgeAdmin` but `defaultTab`: `NudgeSequences` (pass `onPreview` to show "Preview" on its steps), `NudgeEmails` (`email="<sequence>.<step>"` to pick the first one), `NudgePlan`, `NudgeSends`, `NudgePerson`, and `NudgeEmailPreview` (`sequence` and `step` props) for one email and its test send.

## Bring your own UI

Three levels, from no work to full control ([`examples/readme/custom-ui.tsx`](examples/readme/custom-ui.tsx)):

1. **Drop in** `NudgeAdmin`, one of its tabs, or `NudgePreferences`.
2. **Theme** them: the CSS variables above, and any string with `labels`.
3. **Headless**: the hooks behind the components, with no markup and no CSS. They share one code path with the built-in UI.

```tsx
import { useNudgePreferences } from "better-nudge/react";

export function MyPreferences({ token }: { token?: string }) {
  const { data, error, loading, update, updating } = useNudgePreferences(authClient, { token });
  if (loading) return <p>Loading…</p>;
  if (error) return <p role="alert">{error.message}</p>;
  return data?.sequences.map((s) => (
    <label key={s.id}>
      <input type="checkbox" checked={s.subscribed} disabled={updating} onChange={(e) => update(s.id, e.target.checked)} />
      {s.label}
    </label>
  ));
}
```

Every hook returns `{ data, error, loading, reload }` plus its actions; an action returns a promise that rejects with a `NudgeClientError` (`message`, `code`, `status`), and `error` is one too.

| Hook | Data | Actions |
|---|---|---|
| `useNudgePreferences(client, { token? })` | the person's preferences | `update(scope, subscribed)`: flips the switch in `data` at once, keeps the server's answer, and puts the switch back when it rejects; `updating` |
| `useNudgeSequences(client)` | `{ sequences, unsubscribes30d, sendToUnverified, from }`; each sequence with its steps (sample values and 30 day counts), start and stop rules, 30 day counts and `daily` | `setMode(sequence, mode)`, `preview(ref)`, `sendTest(ref)` |
| `useNudgeEmails(client)` | `{ emails }`: every step with its sequence, keyed `<sequence>.<step>` | |
| `useNudgePlan(client)` | the next run (`Plan`); a `reload()` while it loads waits for it, then loads once | |
| `useNudgeSends(client, { sequence?, status?, to?, offset?, limit? })` | `{ rows, total, statusCounts }`; `status` may be `"stuck"`, `to` matches part of the address in any case; a page or status change keeps the `statusCounts` it has (they depend on the sequence and the address), `reload()` counts again | `suppress(userId)` |
| `useNudgePerson(client)` | the person looked up, or null | `lookup(email)`, `unsubscribe(scope = "all")`, `resubscribe(scope)`, `suppress()`; each rejects with code `PERSON_NOT_LOADED` while a lookup loads or after it failed, so it never acts on the previous person |
| `useNudgeEmailPreview(client, { sequence, step, userId?, sample?, locale?, marks? })` | `{ subject, html?, text?, from, to, marked? }`: `sample` overrides the step's `preview` values, `marks` adds where each value went | `sendTest()`, with the same inputs |

To keep the built-in markup but none of its look, pass `unstyled` to any component: it renders no `nudge-` class, so the stylesheet has no effect and your own CSS starts from plain HTML.

## Concepts

- **Anchor**: the moment a step's delay counts from. `on("event")` anchors on the first time the event happened, `last("event")` on the latest. `signup` is read from `user.createdAt`; `login` (every new session) and `email_verified` are recorded by the plugin itself. Anything else you record with `track`.
- **Steps**: `step("36h" | "5d" | "2w" | "90m", { id, template, category?, preview? })`, in increasing delay order (`preview`: the sample values of the admin, see [Admin](#admin)). Durations use `m`, `h`, `d`, `w`. Only the latest step that is due is sent: after a 10 day gap you get day 10, not day 5 then day 10.
- **Step ids are explicit and stable.** The id is part of the dedupe key, so you can insert or remove a step without resending the others, but renaming an id (or a sequence id) resends that step to everyone still inside its grace window. Ids, sequence ids and event names match `/^[a-z0-9][a-z0-9_.-]{0,63}$/`; a sequence cannot be called `all` or `suppressed`. The plugin throws at startup otherwise.
- **Dedupe key**: one email is `mode:sequence:step:user:anchor`, and `mode:sequence:step:organization:user:anchor` in an [organization sequence](#organizations).
- **Grace** (default `"48h"`): a step due for longer than this is never sent. This is what prevents a blast to old users the first time you deploy. For history older than the plugin, call `auth.api.nudgeBackfill` once so `stopWhen` knows what happened before install (see [Events](#events); `rows: [{ userId, firstAt, lastAt, count }]`). `login` and `email_verified` are only recorded from the install on: if a sequence starts or stops on them, backfill `login` from your `session` table (one row per user: min and max `createdAt`, count) and `email_verified` from `user.updatedAt` of the verified users.
- **stopWhen**: `on("event")` stops the sequence when the event happened after the anchor, or a function `({ userId, anchor, data, user }) => boolean | Promise<boolean>`. Pass an array to combine them (any one stops).
- **Categories**: `"marketing"` (default) has the unsubscribe link and headers, honours opt-outs, counts against the budget and only goes to verified addresses. `"transactional"` has none of that, for things like "confirm your email".
- **Verified addresses**: a marketing step skips a user whose `emailVerified` is not true (`unverified` in the plan and the report), and the next run tries again while the step is in grace. Transactional steps ignore this rule, so a "confirm your email" reminder still reaches the unverified address. `sendToUnverified: true` lifts it.
- **Budget**: `dailyBudget` (default 1) marketing emails per person over a rolling 24 hours. Sequences earlier in the array win. A step held back by the budget is retried by the next run until its grace expires.
- **Modes**: each sequence is `"off"`, `"dry_run"` or `"live"`. The default is `"dry_run"`. The admin's choice overrides the `mode` in code.
- **Staging**: set `testRecipient` and every live send goes to that address instead of the user's.

## Sequences

`sequence(id, { start | candidates, steps, stopWhen?, stillEligible?, mode?, label?, description?, scope?, recipients? })`; `scope: "organization"` and `recipients` are for [organizations](#organizations). `label` and `description` are what people see on the preferences page (default: the id).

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

## Organizations

With Better Auth's [organization plugin](https://www.better-auth.com/docs/plugins/organization), a sequence can be about a workspace instead of a person: `scope: "organization"`. Each organization is a candidate, and its email goes to each of its recipients ([`examples/readme/organizations.ts`](examples/readme/organizations.ts)):

```ts
import { organization } from "better-auth/plugins";
import { last, nudge, on, sequence, step } from "better-nudge";

betterAuth({
  plugins: [
    organization(),
    nudge({
      // from, send, ...
      sequences: [
        // Organization created, nobody invited after 3 days: email the owner.
        sequence("invite_team", {
          scope: "organization",
          start: on("organization.created"),
          stopWhen: on("member.invited"),
          steps: [step("3d", { id: "invite", template: inviteTeam })],
        }),
        // Nothing rendered for 3 weeks: email its owners and admins.
        sequence("quiet_workspace", {
          scope: "organization",
          start: last("render"),
          recipients: ["owner", "admin"],
          steps: [step("3w", { id: "quiet", template: quiet })],
        }),
      ],
    }),
  ],
});
// Where a render happens: auth.api.nudgeTrack({ body: { organizationId, event: "render" } })
```

- **Recipients**: member roles, default `["owner"]`; a member matches when one of its comma-separated roles (`"member,admin"`) is listed. Or a function `(organization, members) => userId[]`.
- **Anchors and stops read the organization's activity**: `on("organization.created")` reads `organization.createdAt` (index it on a large table), and `on`/`last` of any other event read what was recorded for the organization with `nudgeTrack({ body: { organizationId, event } })`. The browser may record an organization event too (`authClient.nudge.track({ event, organizationId })`), when it is in `clientEvents` and the signed-in user is a member of that organization (403 `NOT_A_MEMBER` otherwise).
- **Recorded for you**: `member.invited` (an invitation is created), `member.added` (an invitation is accepted, or `addMember`), `member.removed` (`removeMember` or a member leaves), through the organization plugin's own routes. Deleting an organization through its route deletes its activity. These names and `organization.created` belong to organization sequences; `signup`, `login` and `email_verified` to person sequences, and startup throws on a mix.
- **Everything else is per recipient**: unsubscribes (that sequence or all), suppression, verified addresses, `canReceive`, the daily budget, the send window in the recipient's time zone. One person who owns two organizations gets one email for each (the dedupe key holds the organization), within their daily budget.
- **Right before sending**, the organization and its members are read again: an organization deleted, or a recipient who left it or lost the role, is skipped `no_recipient`.
- **Templates** get `organization` (`id`, `name`, `slug` and the rest of its row) next to the recipient `user`; stop functions and `stillEligible` get it too. Treat `data` of an organization event as member-written: any member may record it from the browser, and it lands in the emails to owners and admins, so escape it (`escapeHtml`) like the organization's name. The admin previews an organization sequence with a sample organization.
- **`candidates`** works the same, with rows `{ organizationId, anchor, data? }`.
- The admin shows the organization's name under the recipient in the plan and the sent list, and next to each send in the People tab. There is no lookup by organization: look up a recipient.
- `nudgeBackfill` is per person only; seed an organization's history with `nudgeTrack` and an explicit order of events.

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

> **What it does and does not do for GDPR.** It gives you the tools: one-click unsubscribe (RFC 8058), a preferences page, suppression after a bounce or complaint, an export, a retention period, deletion with the account, and a `canReceive` hook for consent. It does not decide your lawful basis or record consent for you: by default it sends, so if your emails need consent, return `false` from `canReceive` until you have it. Your provider keeps its own logs.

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
- The link is signed with a key derived from Better Auth's current secret (or with `secret` when you set it). Without `secret`, a link is accepted under any secret Better Auth still has: every version of `secrets` (`BETTER_AUTH_SECRETS`) and the legacy `BETTER_AUTH_SECRET`, so a versioned rotation keeps the links already sent working until you drop the old version. Replacing the secret outright, or changing `secret`, invalidates them. The built-in page posts to `appUrl` (default: the origin of Better Auth's `baseURL`), which must be one of Better Auth's trusted origins: Better Auth refuses the form's submit from any other.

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

- **Measured** (`pnpm bench`, [docs/benchmarks.md](docs/benchmarks.md)): on PGlite in process (no network) on an Apple M4 Pro, a first live run over 100,000 users (1,781 due, 1,087 sent, `maxPerRun` raised) takes about 1 s and 3,547 database calls, then 80 ms and 89 calls once nothing new is due; at 300,000 users, 2.6 s then 0.3 s. Beyond the scan, the cost follows the rows due, not the users: about 8 calls per 50 due rows, plus 3 per email sent.
- **Over the network** every call is a round trip: with 1 ms added to each, the 100,000 user run takes 5.7 s (14.3 s before the checks were batched). Keep the database close to where the run executes.
- **Batches**: candidates are read 500 at a time, not all in memory, and checked 50 at a time, each chunk on one batched read; the rows that pass are read again in one batch right before they are sent (see [Safety](#safety)).
- **One run at a time**: a run takes a lock. A second one, started while the first is working, does nothing and returns `locked: true`, so the daily budget is never exceeded by overlapping crons. The run refreshes its lock before each row, so only a lock left untouched for `maxRunMs` plus 60 s (a crashed run) is taken over. The lock needs the unique key on `nudgeSetting.sequence` (see [Create the tables](#quick-start)).
- **`maxRunMs`** (default 240000): past it, the run starts no new email, and reports `stoppedBy: "deadline"`; the next run picks up. Keep it under your platform's function limit. `maxPerRun` (default 200) is the circuit breaker: `tripped: true`, `stoppedBy: "maxPerRun"`.
- **Stuck sends**: a row left `claimed` by a run that died mid-send, older than 2 x `sendTimeoutMs` plus 60 s, is counted as `stuck` in the report and shown in the admin. It is never resent: the email may have left.

The report has `startedAt`, `durationMs`, `locked`, `tripped`, `stoppedBy`, `perSequence` (`sent`, `dryRun`, `failed`, `skipped` by reason, `error`), `stuck` and `purged`. `stuck` and `purged` are absent from a locked run and when counting or purging failed (the error is logged), never a false 0.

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

- Only a `send` that throws is retried, up to 3 attempts, and not when the error carries `retryable: false`. So when the email may have gone out (a network error or a 5xx after the request left, with no idempotency key to dedupe the retry), throw `Object.assign(new Error("..."), { retryable: false })`: the row is failed for good. The built-in senders do this for you (see [Providers](#providers)).
- A `send` that times out (`sendTimeoutMs`, default 30 s), a process that crashes mid-send and a stuck `claimed` row are never retried.
- `send` receives an `idempotencyKey` (the row's key): pass it to your provider if it supports one.
- After each row's checks and callbacks, its unsubscribes, suppression, user (and, for a marketing step, whether the address is still verified), start and stop events and, for an organization, members are read again before its send, in one batch for up to 50 rows. At that re-check, everything the row stands on (those reads, the other checks, your `stopWhen` functions, `stillEligible` and `canReceive`) is at most 49 sends and at most 5 seconds old: once 5 s have passed since a chunk's read, the rows still waiting are checked again on a new read, callbacks included. The one exception is the first row of a chunk when its own callbacks take longer than 5 s. The 5 s are counted at the re-check: rendering the template and claiming the row come after it. An unsubscribe that lands inside that window is seen by the next run.
- A step already sent to a person on one anchor is not sent on another; a send that may have left (failed for good, or still `claimed` after a crash) counts as sent there. A retryable failure is retried by the next run, never twice in one run.

### Rate limits

The public routes carry Better Auth rate limits, per IP: `/nudge/track` 60 a minute, `/nudge/preferences*` 30 a minute. Better Auth applies them in production (or with `rateLimit: { enabled: true }`) and answers 429 past them. Override one with Better Auth's own `rateLimit.customRules`, which wins over a plugin's rules:

```ts
betterAuth({ rateLimit: { customRules: { "/nudge/track": { window: 60, max: 300 } } } });
```

`/nudge/unsubscribe*` has no limit on purpose. Gmail and Yahoo send one-click unsubscribes (RFC 8058) from shared IPs, and without a client IP Better Auth counts the whole app in one bucket: a 429 there would leave the mail client showing "Unsubscribed" while the row is never written and the emails go on. Every request needs a valid HMAC token, so a limit would protect nothing.

## Databases

Tested against Postgres (PGlite) and SQLite (Node's `node:sqlite`, Node 22.5 or later to run that suite; the plugin itself needs Node 20), through Better Auth's Kysely, Drizzle and Prisma adapters. MySQL goes through the same Better Auth adapter calls but is not tested. **MongoDB is untested**: the unique keys are table-level indexes, which the MongoDB adapter creates like any other: it runs its index creation before the first write to each collection, in each process, and a write fails when that creation fails (a collection that already holds duplicate keys, say), so nothing is sent without the index.

## API reference

**Exports** of `better-nudge`: `nudge`, `sequence`, `step`, `on`, `last`, `escapeHtml`, `parseDuration`, `nudgeSchema`, `NUDGE_ERROR_CODES`, `ValidationError`, `validateSequences` and the types. `better-nudge/client`: `nudgeClient`. `better-nudge/providers`: the five senders and `resendWebhook`. `better-nudge/react`: `NudgeAdmin`, `NudgeSequences`, `NudgeEmails`, `NudgePlan`, `NudgeSends`, `NudgePerson`, `NudgeEmailPreview`, `NudgePreferences`, the hooks (`useNudgePreferences`, `useNudgeSequences`, `useNudgeEmails`, `useNudgePlan`, `useNudgeSends`, `useNudgePerson`, `useNudgeEmailPreview`), `NudgeClientError`, `defaultLabels`, `frLabels`; `better-nudge/react/styles.css`.

**`auth.api` (server only)**: `nudgeRun()`, `nudgeTrack` (`userId` or `organizationId`), `nudgeBackfill`, `nudgeExportUser`, `nudgeSuppress`.

**HTTP routes** under Better Auth's base path:

| Route | Who |
|---|---|
| `GET` or `POST /nudge/run` | Bearer `cronSecret` |
| `POST /nudge/track` | Signed-in user, `clientEvents` only; with `organizationId`, a member of it |
| `GET /nudge/unsubscribe?t=`, `POST /nudge/unsubscribe?t=`, `POST /nudge/unsubscribe/choices?t=` | Signed token |
| `GET /nudge/preferences`, `POST /nudge/preferences/update` | Session or `?t=` token |
| `/nudge/admin/*` | `isAdmin` |

**Errors**: every error a route answers is `{ error, code }`: `error` a sentence for people, `code` a stable string for your code (`NUDGE_ERROR_CODES` and the `NudgeErrorCode` type, also `$ERROR_CODES` on the plugin and the client plugin, Better Auth style). A 401 from a signed-out admin route comes from Better Auth itself, in its own shape.

| Code | Status | When |
|---|---|---|
| `INVALID_INPUT` | 400 | A missing or malformed field; `error` names it |
| `DATA_TOO_LARGE` | 400 | `track` data over 4 KB |
| `UNKNOWN_SCOPE` | 400 | A preferences or admin scope that is not `all`, `suppressed` or a listed sequence |
| `UNAUTHORIZED` | 401 | No session, or a wrong cron bearer |
| `CRON_DISABLED` | 401 | `/nudge/run` without `cronSecret` |
| `INVALID_LINK` | 401 | A forged or malformed `?t=` token |
| `FORBIDDEN` | 403 | Not an admin |
| `EVENT_NOT_ALLOWED` | 403 | An event outside `clientEvents` |
| `NOT_A_MEMBER` | 403 | A browser `track` for an organization the user is not a member of |
| `ADDRESS_SUPPRESSED` | 403 | A suppressed person changing preferences |
| `SIGN_IN_TO_RESUBSCRIBE` | 403 | Resubscribing with a token, without a session |
| `UNKNOWN_SEQUENCE`, `UNKNOWN_STEP` | 404 | An admin call naming no such sequence or step |
| `USER_NOT_FOUND` | 404 | No such user |
| `TEMPLATE_FAILED` | 422 | A preview or test send whose template threw; `error` is its message |
| `SEND_FAILED` | 502 | A test send the provider refused; `error` is its message |
| `NUDGE_DISABLED` | 503 | A run, a preview or an email link while the plugin is off: no usable link secret, or organization sequences without the organization plugin; `error` says what to set (see [Quick start](#quick-start)) |

**Options**:

| Option | Default | What it does |
|---|---|---|
| `secret` | derived from Better Auth's secrets | HMAC key of the links in emails, 32+ chars; set it to keep the links independent of Better Auth's secrets |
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
| `sendToUnverified` | `false` | Also send marketing steps to unverified addresses (transactional steps always go) |
| `sendWindow` | none | Hours emails may leave, in the person's time zone |
| `locale` | none | `(user) => string`, given to templates |
| `appUrl` | origin of `baseURL` | Base of the links; Better Auth refuses form posts from an origin it does not trust |
| `isAdmin` | `admin` among the comma-separated `user.role` | Guard of the admin routes |
| `previewAssets` | none | `{ [contentId]: url }` or `(id) => url`: the inline `cid:` images of the admin preview |
| `unsubscribe` | `{ locale: "en" }` | `redirectTo` for your own page, `locale` `"en"` or `"fr"` of the built-in one |
| `testRecipient` | none | Sends every live email there (staging) |
| `schema` | none | Renames the plugin's tables or columns |

Without a Better Auth `baseURL`, `appUrl` is required: the run fails with `nudge needs appUrl or a Better Auth baseURL` otherwise.

Full, compiled samples: [`examples/next`](examples/next) (auth, vercel.json, admin, preferences and unsubscribe pages), [`examples/cloudflare`](examples/cloudflare), and one file per README snippet in [`examples/readme`](examples/readme).

## Limits

No broadcasts (one-off campaigns), no click or open tracking, one send window for all sequences, a bounce webhook for Resend only (others call `nudgeSuppress`), MySQL and MongoDB are untested. Organizations need Better Auth's organization plugin (teams are not built in), and the admin has no lookup by organization.

## License

MIT
