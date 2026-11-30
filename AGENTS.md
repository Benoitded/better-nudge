# AGENTS.md

Guidance for coding agents (Claude Code, Codex and others) and humans working on better-nudge. `CLAUDE.md` only imports this file. The user-facing guide is `README.md`; keep both true when behaviour changes.

## What this is

A [Better Auth](https://better-auth.com) plugin (1.7 and later) that sends reminder emails by reconciliation: every run reads the current state, works out which email is due for whom, re-checks right before sending, and records each send under a unique key. There is no per-user workflow to start or cancel.

```
cron ──> /nudge/run ──> engine/run.ts ──> per sequence: candidates (page of 500)
                                              │
                                              ▼
                          engine/evaluate.ts: due step? stopped? unsubscribed? budget? window?
                                              │
                                              ▼
                          store.ts: claim the row (unique key) ──> send() ──> sent | failed
```

## Commands

```bash
pnpm install
pnpm test                          # vitest on PGlite (Postgres)
NUDGE_TEST_DB=sqlite pnpm test     # the same suites on node:sqlite (Node 22.5+)
NUDGE_TEST_DB=drizzle-pg pnpm test    # the same suites on the Drizzle adapter over PGlite
NUDGE_TEST_DB=prisma-sqlite pnpm test # the same suites on the Prisma adapter over a SQLite file (client generated offline)
pnpm vitest run tests/run.test.ts  # one file
pnpm lint                          # Biome
pnpm typecheck                     # src, examples, the built .d.mts with exactOptionalPropertyTypes
pnpm build                         # tsdown to dist/
pnpm check:exports                 # publint, attw on the packed package, require() of the build (tests/smoke/require.cjs)
pnpm screenshots                   # regenerates docs/images/ (Playwright, fake data on PGlite)
pnpm bench                         # engine benchmark, not part of pnpm test (docs/benchmarks.md has the flags and the numbers)
```

Vitest and tsdown need Node 22. The plugin itself supports Node 20: CI builds on 22 then runs `tests/smoke/node20.mjs` and `tests/smoke/require.cjs` on Node 20.19.

## Layout

| Path | What |
|---|---|
| `src/plugin.ts` | `nudge(options)`: validation, schema, hooks (login, email verified, and the organization plugin's member routes), endpoints |
| `src/define.ts` | `sequence`, `step`, `on`, `last`, `validateSequences` |
| `src/engine/` | `run.ts` (lock, deadline, retention, report), `evaluate.ts` (pages, chunked checks, the re-read before sending), `due.ts` (which step is due) |
| `src/store.ts` | every database access, through the Better Auth adapter only |
| `src/schema.ts` | the four tables: `nudgeActivity` (a user's or an organization's), `nudgeSend`, `nudgeSetting`, `nudgeUnsubscribe`. Never Better Auth's own tables: the `user.createdAt` index is the project's (README) |
| `src/endpoints/` | HTTP routes (`run`, `track`, `unsubscribe`, `preferences`, `admin`) and `shared.ts` (`refuse`) |
| `src/unsubscribe.ts` | signed tokens and the built-in preferences page (en, fr) |
| `src/providers/` | `resend`, `cloudflare`, `cloudflareApi`, `postmark`, `smtp`, `resendWebhook` |
| `src/react/` | `hooks.ts` (the headless layer every component uses), `NudgeAdmin` and its tabs (each also standalone), `NudgePreferences`, labels (`labels.ts`, `fr.ts`), `styles.css`. Every class goes through `useCx()` so `unstyled` can drop it |
| `src/client.ts` | `nudgeClient()` for `createAuthClient` |
| `tests/helpers/` | `makeAuth.ts` (picks the database), `pgAuth.ts` (PGlite), `sqliteAuth.ts`, `drizzleAuth.ts`, `prismaAuth.ts` and `prismaSetup.ts` (generates the client) |
| `tests/fixtures/` | the Drizzle and Prisma schemas `npx auth generate` wrote and their migrations (generated, not linted; see `CONTRIBUTING.md` to regenerate) |
| `examples/` | compiled by `pnpm typecheck`: `next/`, `cloudflare/`, and `readme/` (one file per README snippet) |
| `docs/superpowers/` | design specs and plans, in French (history, not user docs) |
| `docs/benchmarks.md`, `scripts/bench.ts` | the engine benchmark and its numbers before and after the chunked checks |

## Invariants (never break these)

- **No duplicate send.** A send key is `${mode}:${sequence}:${stepId}:${userId}:${anchorSeconds}`, or `${mode}:${sequence}:${stepId}:${organizationId}:${userId}:${anchorSeconds}` in an organization sequence (per-user keys never change), with a unique index. The row is claimed before `send()`. Only a `send` that throws is retried, at most 3 attempts, and never when the error has `retryable: false`. A timeout, a crash mid-send, a stuck `claimed` row: never retried. When in doubt, miss the email rather than send it twice.
- **Re-check right before sending**: after a row's checks (and the project's callbacks), unsubscribes, suppression, the user (verified, for marketing), the start activity and the `stopWhen` events are read again before it is sent; in an organization sequence, the organization and its members too. The read is batched per chunk (`CHUNK` = 50 rows, `CHUNK_MS` = 5 s in `src/engine/evaluate.ts`, timed with `performance.now()`): at its re-check a row stands on data and callback answers at most 49 sends and 5 s old, because once 5 s have passed since the chunk's read the rows not yet sent are checked again on a new read, callbacks included (only the chunk's first row may exceed it, by its own callbacks). The 5 s end at the re-check; render and claim come after. A chunk's rows that pass count for the rows after them (budget, "sent since the anchor"), so a row whose email then fails holds back, never doubles, the next ones. "Sent since the anchor" also counts rows that may have left (`claimed`, failed not retryable), and a key yielded once is never yielded again in the same run. Measure with `pnpm bench` before changing either constant (`docs/benchmarks.md`).
- **The plugin schema never touches Better Auth's tables** (no index on `user`): a plugin index there is created on every app write path by some adapters (MongoDB), can clash with an index the project already has, and blocks writes on Postgres while it builds. The README tells the project to add `user.createdAt` itself.
- **Works without the organization plugin.** Only organization sequences need it (otherwise the plugin turns itself off, see below); its tables are read only for them, and its hooks match only its routes.
- **Adapter only.** No raw SQL: only the Better Auth adapter methods (`create findOne findMany count update updateMany delete deleteMany incrementOne transaction`) and its operators. The plugin must work on any Better Auth database.
- **Uniqueness, concurrency and lock tests run on a real database** (`makeAuth`: Kysely on PGlite or SQLite, Drizzle, Prisma), never on the memory adapter, which has no unique index. The keys are table-level unique `indexes` in `src/schema.ts`, never field-level `unique: true` (the MongoDB adapter only creates table-level indexes); `claimSend`'s twin check stays as the last guard.
- **Unsubscribe scopes**: `"all"` blocks marketing only, a sequence id blocks that sequence, `"suppressed"` blocks everything and cannot be undone by the person. A token from an email link can only unsubscribe; resubscribing needs a session.
- **Every endpoint error is `{ error: string, code }`**, built with `refuse(code, error?)` from `src/endpoints/shared.ts`; a new code goes in `src/errors.ts` and the README's error table.
- **Providers add no dependency**: `fetch` or the object the caller passes. A provider without an idempotency key throws `retryable: false` when the email may have left (network error, 5xx).
- **The hour of the send window** is read with a fixed `"en-US"` formatter (`formatToParts`, `h23`, `latn`), never the server's locale.
- **Marketing steps skip unverified addresses** (`unverified`) unless `sendToUnverified`; transactional steps never check.
- **The link key is never Better Auth's raw secret**: `secret` when set, otherwise HMAC-SHA256 of `"better-nudge:links"` keyed by it (`linkSecret` in `src/unsubscribe.ts`). Links are signed with the key of the current secret and verified against the keys of every configured version and the legacy secret (`linkSecrets`, `verifyLink`).
- **Startup validation throws `ValidationError`** in `nudge()` with a sentence that says what to change (`secret` 32+ chars when set, `cronSecret` 16+, `retention` long enough, `grace` 24h+ with a send window, ids matching `/^[a-z0-9][a-z0-9_.-]{0,63}$/`).
- **`init` never throws**: a throw there fails every Better Auth request, sign-in included. What only shows once Better Auth is built (no usable link secret when `secret` is absent: missing, under 32 chars or Better Auth's public default; organization sequences without the organization plugin) is `configProblem` in `src/endpoints/shared.ts`: one `console.error` at `init`, then `resolveRequest` and `verifyLink` refuse with `NUDGE_DISABLED` (503). Tracking and the hooks keep recording.

## Conventions

- TypeScript strict, ESM only, `engines.node >=20`. Double quotes. Never the em dash character, in code, comments or docs.
- Code, comments, README and commit messages in English. French strings (`src/react/fr.ts`, the French unsubscribe page) use correct French with "vous".
- Public types are exported one by one from `src/index.ts`, never `export type *`.
- A change to the public API updates, in the same change: `README.md` (and its compiled twin in `examples/readme/`), `CHANGELOG.md`, and the tests.
- A change to the admin or preferences UI: run `pnpm screenshots` and commit the new images.
- Commits: `feat:`, `fix:`, `docs:`, `test:`, `chore:`, `refactor:` then what it does. Few, large commits; no attribution lines.

## Before you say it is done

`pnpm lint && pnpm typecheck && pnpm test && NUDGE_TEST_DB=sqlite pnpm test && NUDGE_TEST_DB=drizzle-pg pnpm test && NUDGE_TEST_DB=prisma-sqlite pnpm test && pnpm build && pnpm check:exports`
