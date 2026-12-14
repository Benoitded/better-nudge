# Sequences

A sequence is a list of steps that start from one moment (the anchor), each sent after its delay unless something stops it. There is no per-user workflow: every run works out from the current state which step is due for whom.

## Concepts

- **Anchor**: the moment a step's delay counts from. `on("event")` anchors on the first time the event happened, `last("event")` on the latest. `signup` is read from `user.createdAt`; `login` (every new session) and `email_verified` are recorded by the plugin itself. Anything else you record with `track` (see [Events](#events)).
- **Steps**: `step("36h" | "5d" | "2w" | "90m", { id, template, category?, preview? })`, in increasing delay order (`preview`: the sample values of the admin, see [Admin](admin.md)). Durations use `m`, `h`, `d`, `w`. Only the latest step that is due is sent: after a 10 day gap you get day 10, not day 5 then day 10.
- **Step ids are explicit and stable.** The id is part of the dedupe key, so you can insert or remove a step without resending the others, but renaming an id (or a sequence id) resends that step to everyone still inside its grace window. Ids, sequence ids and event names match `/^[a-z0-9][a-z0-9_.-]{0,63}$/`; a sequence cannot be called `all` or `suppressed`. The plugin throws at startup otherwise.
- **Dedupe key**: one email is `mode:sequence:step:user:anchor`. An [organization sequence](organizations.md) puts the organization before the user, and a `ref` from `candidates()` goes after it (see [Several objects per person](#several-objects-per-person-ref)).
- **Grace** (default `"48h"`): a step due for longer than this is never sent. This is what prevents a blast to old users the first time you deploy. For history older than the plugin, call `auth.api.nudgeBackfill` once so `stopWhen` knows what happened before install (`rows: [{ userId, firstAt, lastAt, count }]`). `login` and `email_verified` are only recorded from the install on: if a sequence starts or stops on them, backfill `login` from your `session` table (one row per user: min and max `createdAt`, count) and `email_verified` from the time each address was verified, if you keep it. `user.updatedAt` is only an upper bound (any profile edit moves it): backfilled from it, a stop on `email_verified` may stop a sequence whose anchor came after the real verification.
- **stopWhen**: `on("event")` stops the sequence when the event happened after the anchor, or a function `({ userId, anchor, data, user }) => boolean | Promise<boolean>`. Pass an array to combine them (any one stops).
- **Categories**: `"marketing"` (default) has the unsubscribe link and headers, honours opt-outs, counts against the budget, needs `canReceive` and only goes to verified addresses. `"transactional"` has none of that, for things like "confirm your email".
- **Consent**: as soon as one step is marketing, `nudge()` needs `canReceive`, your rule for who may receive marketing emails. See [GDPR](gdpr.md#consent).
- **Verified addresses**: a marketing step skips a user whose `emailVerified` is not true (`unverified` in the plan and the report), and the next run tries again while the step is in grace. Transactional steps ignore this rule. `sendToUnverified: true` lifts it.
- **Budget**: `dailyBudget` (default 1) marketing emails per person over a rolling 24 hours. Sequences earlier in the array win. A step held back by the budget is retried by the next run until its grace expires.
- **Modes**: each sequence is `"off"`, `"dry_run"` or `"live"`. The default is `"dry_run"`. The admin's choice overrides the `mode` in code.
- **Staging**: set `testRecipient` and every live send goes to that address instead of the user's.

## Defining a sequence

`sequence(id, { start | candidates, steps, stopWhen?, stillEligible?, mode?, label?, description?, scope?, recipients? })`. `scope: "organization"` and `recipients` are for [organizations](organizations.md). `label` and `description` are what people see on the preferences page (default: the id).

```ts
sequence("welcome", {
  start: on("signup"),
  steps: [
    step("5d", { id: "tips", template: tips }),
    step("10d", { id: "first-alert", template: createAlert }),
  ],
  stopWhen: on("first_search"),
});
```

## Candidates from your own data

When "who is eligible" lives in another system, use `candidates` instead of `start`, and `stillEligible` for a last check right before sending ([`examples/readme/candidates.ts`](https://github.com/Benoitded/better-nudge/blob/main/examples/readme/candidates.ts)):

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

`candidates` may over-select, the engine filters. The `anchor` may be a `Date`, an ISO string or a timestamp. The `anchor` must be stable from one run to the next (never `new Date()`): it is part of the dedupe key, and an anchor in the future or within a second of now is refused (`unstable_anchor`). A row without a string `userId`, a valid anchor, or a valid `ref` is skipped (`error`) with a warning.

### Several objects per person: `ref`

Without a `ref`, a step already sent to a person after a row's anchor counts for every row of that person. That covers an anchor that drifts with `now`, but it also means one person with two unpaid invoices gets one reminder: the one for the second invoice is held back because the first went out after its due date.

Give each row a `ref`, the id of the object it is about, and each object gets its own emails:

```ts
sequence("invoice_due", {
  candidates: async ({ window }) => {
    const rows = await billing.unpaidBetween(window.from, window.to);
    return rows.map((r) => ({ userId: r.userId, ref: r.number, anchor: r.dueAt, data: { invoice: r.number } }));
  },
  steps: [step("3d", { id: "reminder", category: "transactional", template: invoiceReminder })],
  stillEligible: async ({ data }) => !(await billing.isPaid(data?.invoice as string)),
});
```

- A `ref` is 1 to 128 printable ASCII characters (an id, not a title): it is part of the dedupe key, which providers send as an HTTP header. Keep it stable: the same object always gives the same `ref`.
- It is stored in `nudgeSend.ref` (see [Tables](tables.md)).
- With a `ref`, only that object's earlier sends count. Rows without one behave as before.
- Organization rows take a `ref` too: `{ organizationId, ref, anchor, data? }`.
- Unsubscribes, the daily budget and the send window stay per person, not per object.

### Callback limits

Your callbacks (templates, stop functions, `stillEligible`, `candidates`, `canReceive`) are bounded by `callbackTimeoutMs` (default 30 s): a template that hangs fails its email, a stop function or `stillEligible` that hangs or throws skips that person (`error`), a `candidates` that hangs fails its sequence for that run. Only templates receive an abort `signal` (`ctx.signal`); the others get none.

## Events

```ts
// In the browser, for the signed-in user. The event must be listed in `clientEvents` (default: none).
await authClient.nudge.track({ event: "search" });

// On the server, where the action happens.
await auth.api.nudgeTrack({ body: { userId: "u_1", event: "search", data: { city: "Lyon" } } });

// For an organization (see Organizations): on the server, or from the browser for a member of it.
await auth.api.nudgeTrack({ body: { organizationId: "org_1", event: "render" } });
await authClient.nudge.track({ event: "render", organizationId: "org_1" });

// Once, for history older than the plugin, so stopWhen knows what happened before.
await auth.api.nudgeBackfill({
  body: { event: "first_search", rows: [{ userId: "u_1", firstAt: new Date("2025-03-01"), lastAt: new Date("2025-06-01"), count: 4 }] },
});
```

`clientEvents: ["search"]` is the allowlist for the browser route; any other event answers 403, `login` and `email_verified` can never be sent from a browser, and `data` is capped at 4 KB of JSON. The server call has no such limits. `authClient` is `createAuthClient({ plugins: [nudgeClient()] })`, with `nudgeClient` from `better-nudge/client`. See [`examples/readme/track.ts`](https://github.com/Benoitded/better-nudge/blob/main/examples/readme/track.ts).

## Templates

A template is a function that returns the email. Escape every value you put in `html` with `escapeHtml` by default, not only what you know a person typed: `user.name`, `organization.name` and `data` (recorded by `track`, from the browser too) all come from users.

```ts
import { escapeHtml, type Template } from "better-nudge";

export const tips: Template = ({ user, unsubscribeUrl, appUrl }) => ({
  subject: `${user.name ?? "Hi"}, three tips to get started`,
  html: `<p>Hi ${escapeHtml(user.name ?? "")},</p><a href="${appUrl}">Open the app</a><a href="${unsubscribeUrl}">Unsubscribe</a>`,
  text: `Open the app: ${appUrl}\nUnsubscribe: ${unsubscribeUrl}`,
});
```

The context is `{ user, organization, data, sequence, step, anchor, locale, unsubscribeUrl, appUrl, signal }`, where `organization` is set for [organization sequences](organizations.md) only, `step` is the step id and `signal` aborts when the template times out. A template may also return `replyTo` and `tags`, forwarded to `send`. `unsubscribeUrl` is set for `marketing` steps: put it in the body (the `List-Unsubscribe` headers are added for you).

React templates need a `render` option, for example `render` from `@react-email/render`. The text version is not derived: give it yourself.

```ts
import { render } from "@react-email/render";

export const welcome: Template = async ({ user }) => {
  const node = Welcome({ name: user.name ?? "" });
  return { subject: "Welcome", react: node, text: await render(node, { plainText: true }) };
};
// and in nudge({ ..., render: (node) => render(node) })
```

See [`examples/readme/templates.ts`](https://github.com/Benoitded/better-nudge/blob/main/examples/readme/templates.ts).
