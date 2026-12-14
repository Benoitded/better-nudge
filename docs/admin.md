# Admin

```tsx
import { NudgeAdmin } from "better-nudge/react";
import "better-nudge/react/styles.css";

export default function Page() {
  return <NudgeAdmin client={authClient} />;
}
```

It needs `nudgeClient()` on your auth client ([`examples/readme/admin.tsx`](https://github.com/Benoitded/better-nudge/blob/main/examples/readme/admin.tsx)).

## Who may open it

Mount it behind your own admin guard; the routes check as well. By default they follow Better Auth's [admin plugin](https://www.better-auth.com/docs/plugins/admin): one of its `adminRoles` (default `["admin"]`) among the comma-separated `user.role`, so `"user, admin"` passes, or the user listed in its `adminUserIds`. Without the admin plugin, the role `admin` is what counts. Pass your own rule for anything else: `nudge({ isAdmin: (user) => user.role === "owner" })` (see [`examples/readme/options.ts`](https://github.com/Benoitded/better-nudge/blob/main/examples/readme/options.ts)).

The admin routes read the session from the database, never from Better Auth's cookie cache, as the admin plugin does: an admin whose role is removed loses access at once. A signed-out request gets Better Auth's own 401, a signed-in non-admin 403 `FORBIDDEN`.

## The tabs

Five tabs, kept in `?nudgeTab=`, and on the right how many emails the next run would send (live sequences only). That count, "stopped now" and the steps' "due now" come from the plan, which evaluates every sequence: it loads only once the Sequences or Next run tab is shown, is shared by both, and loads again once after a mode change, however many changes come in meanwhile.

- **Sequences**: one sentence on the last 30 days (emails sent, dry runs, how many due now are held back because the person already acted, unsubscribes), then a ledger: per sequence a bar per day for the last 30 days (hover one for its date and counts), sent, **stopped now**, failed, and the mode as a dot and a word that opens a menu (Off, Dry run, Live, one line of help each; going live asks first). A row opens on its steps: day, subject (rendered with the sample values when the row first opens, then kept for the session), sent, how many the next run would send (live) or record (dry run), failed, "Preview" (opens the Emails tab on it) and "Send test", then where the sequence starts, what stops it and who it writes to.
- **Emails**: every step in a playground (`?nudgeTab=emails&email=<sequence>.<step>` links to one). Render it with **sample values** (the step's `preview`, each field editable: the name, the string fields of `user` and `data` under their `labels` or their key in words, the organization) or for **a real person** found by email (their own user fields and start-event data only, never the step's samples: a field they lack shows the template's fallback), in a language, on a desktop or phone width; **Values** highlights each injected value, **Variables** shows its name (`{user.name}`, `{user.prenom}`, `{data.city}`, `{organization.name}`, `{unsubscribeUrl}`). "Send me a test" sends the same render to you; it waits while you type and while the preview renders, so the test is what the screen shows.
- **Next run**: the read-only plan: how many are due live and in dry run, per sequence how many are due and why the others are skipped, then the first 500 emails due.
- **Sent**: the history by day, searchable by address, filtered by sequence and by status (each with its count, stuck included). A send opens beside the list (Escape closes it): what it means (a refused address can be suppressed from there; a stuck one is explained), its provider id, attempts and a timeline read from its row. A send cut short before its template rendered has no stored subject, and says so.
- **People**: look one person up by email: their last 100 emails (stuck ones marked) and, sequence by sequence, whether they receive it, with Unsubscribe or Resubscribe; "Unsubscribe from all", "Suppress" and "Lift suppression", each after an inline confirmation, and a JSON export of that admin view, last 100 emails only: for a full access request use `auth.api.nudgeExportUser`.

A test send renders with the chosen values but its unsubscribe link is yours. Every number is one the plugin stores or computes now: skips are not stored, so "stopped now" is the next run's count, not a history. The daily bars are the server's 30 UTC days; they are read from at most 10,000 rows per sequence over the 30 days (not per day), the newest first, so past that the older days show as not counted rather than short, and the 30 day totals are then counted apart.

## Sample values

They come from the step's `preview` option ([`examples/readme/preview.ts`](https://github.com/Benoitded/better-nudge/blob/main/examples/readme/preview.ts)):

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

`user` sets the recipient's other fields in the preview, merged over yours (the admin's); `id` and `email` always stay yours, so a test still comes to you. A template that attaches its logo inline (`<img src="cid:logo">` and an attachment your `send` adds) shows a broken image in the preview, which has no attachment: map each content id to a URL with `previewAssets`. It changes the preview's html only, never what is sent, test sends included:

```ts
nudge({
  // ...
  previewAssets: { logo: "https://example.com/logo.png" },
  // or a function: (id) => `https://example.com/email/${id}.png`
});
```

## Language, look and dark mode

The admin and the preferences component speak French with `locale="fr"` or `labels={frLabels}`, and any string is replaceable with `labels`:

```tsx
<NudgeAdmin client={authClient} locale="fr" labels={{ ...frLabels, sends: "Envoyés" }} />
```

`labelValueSeparator` joins a label and its value wherever the admin writes both ("Sent: 3" in a stacked row, the accessible names): `": "` in English, `" : "` in French (a narrow no-break space before the colon).

Styling is one stylesheet with `nudge-` prefixed classes and CSS variables you can override on `:root` or `.nudge-admin`: `--nudge-accent`, `--nudge-bg`, `--nudge-fg`, `--nudge-muted`, `--nudge-border`, `--nudge-radius`, `--nudge-font`, `--nudge-mono`, `--nudge-success`, `--nudge-danger`, `--nudge-warning` (stuck sends), `--nudge-mark` and `--nudge-var-fg` / `--nudge-var-bg` (the highlighted values and variable names of the Emails tab). The email frame reads them from the admin (`--nudge-mono` included, for the variable names), with `--nudge-fg` as the text of a highlighted value, so the marks follow the scheme; under `unstyled` the frame gets no highlight style.

Dark mode follows, from the closest: the component's `colorScheme` prop (`"light"`, `"dark"`, or `"system"`, the default), then your app's own theme on an ancestor (`data-theme="dark"` or `"light"`, or a `.dark` or `.light` class, as next-themes and Tailwind set on `<html>`), then the OS. So a manual theme toggle needs no remapping; to pin one look whatever the page does, pass `<NudgeAdmin client={authClient} colorScheme="dark" />` (every component takes the prop). Under a pinned scheme or a theme class below `<html>`, set your variable overrides on `.nudge-admin` / `.nudge-prefs` rather than `:root`. The built-in unsubscribe page has no app around it and follows the OS.

Each tab is also a component of its own, with the same props as `NudgeAdmin` but `defaultTab`: `NudgeSequences` (pass `onPreview` to show "Preview" on its steps), `NudgeEmails` (`email="<sequence>.<step>"` to pick the first one), `NudgePlan`, `NudgeSends`, `NudgePerson`, and `NudgeEmailPreview` (`sequence` and `step` props) for one email and its test send.

## Bring your own UI

Three levels, from no work to full control ([`examples/readme/custom-ui.tsx`](https://github.com/Benoitded/better-nudge/blob/main/examples/readme/custom-ui.tsx)):

1. **Drop in** `NudgeAdmin`, one of its tabs, or `NudgePreferences`.
2. **Theme** them: the CSS variables above, and any string with `labels`.
3. **Headless**: the hooks behind the components, with no markup and no CSS. They share one code path with the built-in UI.

```tsx
import { useNudgePreferences } from "better-nudge/react";
import { useState } from "react";

export function MyPreferences({ token }: { token?: string }) {
  const { data, error, loading, update, updating } = useNudgePreferences(authClient, { token });
  const [refused, setRefused] = useState<string | null>(null);
  if (loading) return <p>Loading…</p>;
  if (error || !data) return <p role="alert">{error?.message}</p>;
  // update rolls back and rejects when the server refuses (a link token can only turn lists off).
  const set = (scope: string, on: boolean) => update(scope, on).catch((e: Error) => setRefused(e.message));
  return (
    <>
      <label>
        <input
          type="checkbox"
          checked={data.all}
          disabled={updating || (!data.all && !data.canResubscribe)}
          onChange={(e) => set("all", e.target.checked)}
        />
        All emails
      </label>
      {data.sequences.map((s) => (
        <label key={s.id}>
          {/* With "all" off nothing marketing is sent, whatever the list's own switch says. */}
          <input
            type="checkbox"
            checked={data.all && s.subscribed}
            disabled={updating || !data.all || (!s.subscribed && !data.canResubscribe)}
            onChange={(e) => set(s.id, e.target.checked)}
          />
          {s.label}
        </label>
      ))}
      {refused && <p role="alert">{refused}</p>}
    </>
  );
}
```

Every hook returns `{ data, error, loading, reload }` plus its actions; an action returns a promise that rejects with a `NudgeClientError` (`message`, `code`, `status`), and `error` is one too. Its `message` is the server's sentence and `code` the stable code (see [API](api.md#errors)).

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
