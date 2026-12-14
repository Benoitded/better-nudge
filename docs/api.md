# API reference

## Exports

- `better-nudge`: `nudge`, `sequence`, `step`, `on`, `last`, `escapeHtml`, `parseDuration`, `nudgeSchema`, `NUDGE_ERROR_CODES`, `ValidationError`, `validateSequences` and the types.
- `better-nudge/client`: `nudgeClient`.
- `better-nudge/providers`: the five senders and `resendWebhook`.
- `better-nudge/react`: `NudgeAdmin`, `NudgeSequences`, `NudgeEmails`, `NudgePlan`, `NudgeSends`, `NudgePerson`, `NudgeEmailPreview`, `NudgePreferences`, the hooks (`useNudgePreferences`, `useNudgeSequences`, `useNudgeEmails`, `useNudgePlan`, `useNudgeSends`, `useNudgePerson`, `useNudgeEmailPreview`), `NudgeClientError`, `defaultLabels`, `frLabels`.
- `better-nudge/react/styles.css`.

Peer dependencies: `better-auth` and `@better-auth/core` (`>=1.7.0 <2`, the second comes with the first), and `react >=18` only for the components. The server and client plugins carry the package `version`, like Better Auth's own, and the plugin registers its type with Better Auth: `ctx.context.getPlugin("nudge")` returns the plugin's exact type.

## Server calls

`auth.api` (server only): `nudgeRun()`, `nudgeTrack` (`userId` or `organizationId`), `nudgeBackfill`, `nudgeExportUser`, `nudgeSuppress`.

## HTTP routes

Under Better Auth's base path:

| Route | Who |
|---|---|
| `GET` or `POST /nudge/run` | Bearer `cronSecret` |
| `POST /nudge/track` | Signed-in user, `clientEvents` only; with `organizationId`, a member of it |
| `GET /nudge/unsubscribe?t=`, `POST /nudge/unsubscribe?t=`, `POST /nudge/unsubscribe/choices?t=` | Signed token |
| `GET /nudge/preferences`, `POST /nudge/preferences/update` | Session or `?t=` token |
| `/nudge/admin/*` | `isAdmin` (default: the admin plugin's `adminRoles` and `adminUserIds`), session read from the database |

## Errors

Every error a route answers is `{ message, code }`, the shape of Better Auth's own errors: `message` a sentence for people, `code` a stable string for your code. On the server, a refused `auth.api.*` call throws Better Auth's `APIError`, whose `message` is that sentence. The codes are `NUDGE_ERROR_CODES` and the `NudgeErrorCode` type, also `$ERROR_CODES` on the plugin and the client plugin, Better Auth style. A 401 from a signed-out admin route comes from Better Auth itself.

| Code | Status | When |
|---|---|---|
| `INVALID_INPUT` | 400 | A missing or malformed field; `message` names it |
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
| `TEMPLATE_FAILED` | 422 | A preview or test send whose template threw; `message` is its message |
| `SEND_FAILED` | 502 | A test send the provider refused; `message` is its message |
| `NUDGE_DISABLED` | 503 | A run, a preview or an email link while the plugin is off: no usable link secret, or organization sequences without the organization plugin; `message` says what to set |

## Options

| Option | Default | What it does |
|---|---|---|
| `secret` | derived from Better Auth's secrets | HMAC key of the links in emails, 32+ chars; set it to keep the links independent of Better Auth's secrets |
| `cronSecret` | none (route disabled) | Bearer token of `/nudge/run`, 16+ chars |
| `send` | required | Receives the email and `{ signal }`, returns `{ id? }` or throws |
| `from` | required | Sender |
| `sequences` | required | Array order is the budget priority |
| `canReceive` | required when a step is marketing | `(user, { sequence, category }) => boolean`: who may receive; `() => true` to send to every verified address |
| `render` | none | Turns a template's `react` into html (required for react templates) |
| `clientEvents` | none | Events the browser may send to `/nudge/track` |
| `grace` | `"48h"` | A step due for longer than this is never sent |
| `dailyBudget` | `1` | Marketing emails per person per rolling 24 h |
| `maxPerRun` | `200` | Circuit breaker |
| `maxRunMs` | `240000` | Deadline of a run, and its lock |
| `retention` | `"365d"`, or the minimum when longer | Age at which send rows are deleted and activity data cleared; `false` keeps everything |
| `sendTimeoutMs` | `30000` | `send` is abandoned after this, never retried |
| `callbackTimeoutMs` | `30000` | Limit for templates, stop functions, `stillEligible`, `candidates`, `canReceive` |
| `sendToUnverified` | `false` | Also send marketing steps to unverified addresses (transactional steps always go) |
| `sendWindow` | none | Hours emails may leave, in the person's time zone |
| `locale` | none | `(user) => string`, given to templates |
| `appUrl` | origin of `baseURL` | Base of the links; Better Auth refuses form posts from an origin it does not trust |
| `isAdmin` | the admin plugin's `adminRoles` (default `admin`) among the comma-separated `user.role`, or its `adminUserIds` | Guard of the admin routes |
| `previewAssets` | none | `{ [contentId]: url }` or `(id) => url`: the inline `cid:` images of the admin preview |
| `unsubscribe` | `{ locale: "en" }` | `redirectTo` for your own page, `locale` `"en"` or `"fr"` of the built-in one |
| `testRecipient` | none | Sends every live email there (staging) |
| `schema` | none | Renames the plugin's tables or columns |

Without a Better Auth `baseURL`, `appUrl` is required: the run fails with `nudge needs appUrl or a Better Auth baseURL` otherwise.

`nudge()` checks its options at startup and throws a `ValidationError` with a sentence that says what to change: a `secret` under 32 characters, a `cronSecret` under 16, a bad id or event name, a `retention` shorter than the minimum, a `grace` under 24h with a `sendWindow`, or marketing steps without `canReceive`.

Full, compiled samples: [`examples/next`](https://github.com/Benoitded/better-nudge/blob/main/examples/next) (auth, vercel.json, admin, preferences and unsubscribe pages), [`examples/cloudflare`](https://github.com/Benoitded/better-nudge/blob/main/examples/cloudflare), and one file per snippet in [`examples/readme`](https://github.com/Benoitded/better-nudge/blob/main/examples/readme).
