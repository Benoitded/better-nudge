# AGENTS.md

Guidance for coding agents (Claude Code, Codex and others) and humans working on better-nudge. `CLAUDE.md` only imports this file. The user-facing guide is `README.md` plus `docs/*.md`; keep them true when behaviour changes. `src/engine/`, `src/providers/` and `src/react/` have their own `AGENTS.md`: read it before working there.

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
| `src/plugin.ts` | `nudge(options)`: validation, schema, hooks (login, email verified, the organization plugin's member routes), endpoints, the `BetterAuthPluginRegistry` declaration |
| `src/define.ts` | `sequence`, `step`, `on`, `last`, `validateSequences`, `validateRetention`, `retentionMs` |
| `src/engine/` | the reconciliation engine: `run.ts`, `evaluate.ts`, `due.ts`. Guide: `src/engine/AGENTS.md` |
| `src/store.ts` | every database access, through the Better Auth adapter only |
| `src/schema.ts` | the four tables: `nudgeActivity` (a user's or an organization's), `nudgeSend`, `nudgeSetting` (modes and the run lock), `nudgeUnsubscribe` (unsubscribes and suppression). Never Better Auth's own tables: the `user.createdAt` index is the project's |
| `src/endpoints/` | HTTP routes (`run`, `track`, `unsubscribe`, `preferences`, `admin`) and `shared.ts` (`refuse`) |
| `src/unsubscribe.ts` | signed tokens and the built-in preferences page (en, fr) |
| `src/providers/` | the senders and `resendWebhook`. Guide: `src/providers/AGENTS.md` |
| `src/react/` | the admin, `NudgePreferences`, the headless hooks, `styles.css`. Guide: `src/react/AGENTS.md` |
| `src/client.ts`, `src/version.ts` | `nudgeClient()` for `createAuthClient`; `VERSION`, set on both plugins and kept equal to `package.json` by `tests/package.test.ts` |
| `docs/*.md` | the user docs, shipped in the npm package (`node_modules/better-nudge/docs/`), with `docs/images/` and `docs/benchmarks.md` (`scripts/bench.ts`) |
| `skills/better-nudge/` | the agent skill for projects that install the package (`npx skills add Benoitded/better-nudge`) |
| `context7.json` | what Context7 indexes |
| `tests/helpers/` | `makeAuth.ts` (picks the database), `pgAuth.ts` (PGlite), `sqliteAuth.ts`, `drizzleAuth.ts`, `prismaAuth.ts` and `prismaSetup.ts` |
| `tests/fixtures/` | the Drizzle and Prisma schemas `npx auth generate` wrote and their migrations (generated, not linted; `CONTRIBUTING.md` says how to regenerate after a schema change) |
| `examples/` | compiled by `pnpm typecheck`: `next/`, `cloudflare/`, and `readme/` (one file per docs snippet) |

## Invariants (never break these)

- **No duplicate send.** The send key (`mode:sequence:step:user:anchorSeconds`, with the organization and a `ref` when given; `src/engine/AGENTS.md`) has a unique index and is claimed before `send()`. Keys without a `ref` or an organization never change shape. When in doubt, miss the email rather than send it twice.
- **Re-check right before sending**, on data at most 5 s old (`CHUNK_MS`). The rules and why are in `src/engine/AGENTS.md`; measure with `pnpm bench` before touching `CHUNK` or `CHUNK_MS`.
- **The plugin schema never touches Better Auth's tables** (no index on `user`): some adapters create a plugin index on every app write path (MongoDB), it can clash with the project's own, and it blocks writes on Postgres while it builds.
- **Works without the organization plugin.** Only organization sequences need it; its tables are read only for them, and its hooks match only its routes.
- **Adapter only.** No raw SQL: only the Better Auth adapter methods (`create findOne findMany count update updateMany delete deleteMany incrementOne transaction`) and its operators.
- **Uniqueness, concurrency and lock tests run on a real database** (`makeAuth`), never the memory adapter. Unique keys are table-level `indexes` in `src/schema.ts`, never field-level `unique: true`; `claimSend`'s twin check stays as the last guard.
- **Unsubscribe scopes**: `"all"` blocks marketing only, a sequence id blocks that sequence, `"suppressed"` blocks everything and cannot be undone by the person. A link token can only unsubscribe; resubscribing needs a session. The choices form only acts on the lists it showed (`shown:<id>`).
- **Marketing needs `canReceive`**: `nudge()` throws when a marketing step exists without it. Marketing also skips unverified addresses unless `sendToUnverified`; transactional steps skip that check, but a configured `canReceive` runs for every step (it gets the `category`).
- **Retention**: 365 days by default (or the minimum, the longest step plus grace plus one day, when longer), `false` keeps everything. It deletes old send rows and clears old activity `lastData`, never activity rows.
- **Every endpoint error is `{ message, code }`** (Better Auth's shape), built with `refuse(code, message?)` from `src/endpoints/shared.ts`; a new code goes in `src/errors.ts` and the error table of `docs/api.md`.
- **Admin routes** use `sensitiveSessionMiddleware` (no cookie cache) and, without `isAdmin`, the admin plugin's `adminRoles` and `adminUserIds` (`isAdminByDefault`).
- **The hour of the send window** is read with a fixed `"en-US"` formatter (`formatToParts`, `h23`, `latn`), never the server's locale.
- **The link key is never Better Auth's raw secret**: `secret` when set, otherwise HMAC-SHA256 of `"better-nudge:links"` keyed by it (`linkSecret`), verified against every configured secret version (`linkSecrets`, `verifyLink`).
- **Startup validation throws `ValidationError`** in `nudge()` with a sentence that says what to change.
- **`init` never throws**: a throw there fails every Better Auth request. What only shows once Better Auth is built (no usable link secret, organization sequences without the organization plugin) is `configProblem`: one `console.error`, then `NUDGE_DISABLED` (503) on the plugin's routes and links. Tracking and hooks keep recording.

## Conventions

- TypeScript strict, ESM only, `engines.node >=20`. Double quotes. Never the em dash character, in code, comments or docs.
- Code, comments, docs and commit messages in English. French strings (`src/react/fr.ts`, the French unsubscribe page) use correct French with "vous".
- Public types are exported one by one from `src/index.ts`, never `export type *`.
- A change to the public API updates, in the same change: `README.md` and `docs/*.md` (and their compiled twins in `examples/readme/`), `skills/better-nudge/SKILL.md` when the integration path changes, `CHANGELOG.md`, and the tests.
- A schema change regenerates `tests/fixtures/` (`CONTRIBUTING.md`).
- A change to the admin or preferences UI: run `pnpm screenshots` and commit the new images.
- Commits: `feat:`, `fix:`, `docs:`, `test:`, `chore:`, `refactor:` then what it does. Few, large commits; no attribution lines.

## Before you say it is done

`pnpm lint && pnpm typecheck && pnpm test && NUDGE_TEST_DB=sqlite pnpm test && NUDGE_TEST_DB=drizzle-pg pnpm test && NUDGE_TEST_DB=prisma-sqlite pnpm test && pnpm build && pnpm check:exports`
