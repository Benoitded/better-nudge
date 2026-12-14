# Preferences and GDPR

> **What it does and does not do for GDPR.** It gives you the tools: one-click unsubscribe (RFC 8058), a preferences page, suppression after a bounce or complaint, an export, a retention period on by default, deletion with the account, and a required `canReceive` rule for marketing. It does not decide your lawful basis or record consent for you. Your email provider keeps its own logs.

## Consent

As soon as one step is `marketing`, `nudge()` needs `canReceive`: your rule for who may receive marketing emails. Without it, startup throws a `ValidationError`. Sequences with only `transactional` steps need none.

`canReceive` is called for each email: return `false` to skip it (`not_eligible`); a throw or a timeout skips it too (`error`). With your own consent store ([`examples/readme/gdpr.ts`](https://github.com/Benoitded/better-nudge/blob/main/examples/readme/gdpr.ts)):

```ts
canReceive: async (user, { category }) => category === "transactional" || (await consent.has(user.id, "marketing")),
```

When marketing to your own customers is lawful without prior consent (in the EU, the "soft opt-in": an existing customer, similar products, a way to object at every email), state it once. A new signup who has bought nothing is not an existing customer: a sequence that starts on `signup` needs a consent rule like the one above, not this.

```ts
canReceive: () => true,
```

That choice is yours to make with whoever handles your compliance; the plugin only makes sure it is written down.

## Unsubscribe and preferences

Every marketing email carries a signed link and the `List-Unsubscribe` and `List-Unsubscribe-Post` headers (RFC 8058). The mail client's own button unsubscribes from all marketing emails, one click. The link opens a built-in page: a button for that sequence, an "all emails" checkbox and one checkbox per sequence the person can keep or turn off. Saving the checkboxes only changes the lists the page showed: a sequence switched on after the page loaded is left alone. Set `unsubscribe: { locale: "fr" }` for the French page (`"en"` by default). Transactional steps are never affected.

To use your own page instead, set `unsubscribe.redirectTo` (the token is added as `t`, any query string you put in it is kept) and render `<NudgePreferences>` there (`unsubscribe: { redirectTo: "/unsubscribe" }`, see [`examples/readme/options.ts`](https://github.com/Benoitded/better-nudge/blob/main/examples/readme/options.ts)). The same component, without a token, serves your settings page for signed-in users ([`examples/readme/preferences.tsx`](https://github.com/Benoitded/better-nudge/blob/main/examples/readme/preferences.tsx)):

```tsx
import { NudgePreferences } from "better-nudge/react";

<NudgePreferences client={authClient} />; // signed in: can opt out and back in
<NudgePreferences client={authClient} token={t} />; // from an email link
```

Behind it: `GET /nudge/preferences` and `POST /nudge/preferences/update` (`{ scope: "all" | <sequence id>, subscribed }`), by session or by `?t=<token>`. The rules:

- A token can only unsubscribe. Resubscribing needs a session (`canResubscribe` in the answer), because a link may be forwarded.
- Tokens never expire, and one token controls all of that person's marketing preferences, whatever sequence it came from.
- A suppressed person (bounce or complaint) cannot change anything, by link or by session: 403 `ADDRESS_SUPPRESSED`.
- The link is signed with a key derived from Better Auth's current secret (or with `secret` when you set it). Without `secret`, a link is accepted under any secret Better Auth still has: every version of `secrets` (`BETTER_AUTH_SECRETS`) and the legacy `BETTER_AUTH_SECRET`, so a versioned rotation keeps the links already sent working until you drop the old version. Replacing the secret outright, or changing `secret`, invalidates them. The built-in page posts to `appUrl` (default: the origin of Better Auth's `baseURL`), which must be one of Better Auth's trusted origins: Better Auth refuses the form's submit from any other.
- The unsubscribe routes are never throttled in practice: they carry a rate-limit ceiling no one reaches (see [Rate limits](operations.md#rate-limits)), so a one-click unsubscribe from a mail provider's shared IPs is always written.

## Data you hold

The four tables and what each row holds are in [Tables](tables.md).

- **Export**: `await auth.api.nudgeExportUser({ body: { userId } })` returns the person, their activity (event, first and last time, count, last data), every send and their unsubscribes. Server-side only (no URL). The admin's People tab shows the same with the last 100 sends.
- **Retention**: on by default. At the end of each run, send rows older than `retention` are deleted, and the `lastData` of activity not seen since is cleared (its dates and count stay, so a later occurrence is not taken for a first one). The default is 365 days, or the longest step delay plus `grace` plus 1 day when that is longer. A shorter `retention` than that minimum would drop a key that still guards against a resend, so startup throws and tells you the minimum. `retention: false` keeps everything until the account is deleted.

  ```ts
  nudge({
    // ...
    retention: "90d",
  });
  ```

- **Suppression**: `auth.api.nudgeSuppress({ body: { email, reason } })`, the bounce webhook, or the admin. A suppressed address receives nothing, transactional emails included, and cannot opt back in.
- **Deleting an account** deletes everything the plugin holds about it (activity, sends, unsubscribes), through the foreign keys of its tables (`onDelete: "cascade"`). That covers the plugin's tables only: your email provider keeps its own copies and logs of what it sent, and your own data and logs are yours to handle. The suppression row goes with the account too: if the same address signs up again, it starts with no suppression.
- **No tracking**: no open pixel, no click redirect.
