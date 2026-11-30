# Benchmarks

What one run of the engine costs, measured on a real Better Auth instance (the plugin and Better Auth's organization plugin) with a seeded base. Two runs back to back: **cold**, the first live run (three quarters of the emails due now not sent yet), and **warm**, right after it (nothing new due: the steady state of a cron every few minutes). Then the admin endpoints.

## Reproduce

```bash
pnpm bench                                # PGlite, 10k and 100k users, 100k with and without the index on user.createdAt (the bench creates it, as the README asks a project to)
pnpm bench --users=300000                 # one scale (also --no-user-index)
pnpm bench --db=sqlite                    # node:sqlite instead of PGlite
pnpm bench --users=100000 --latency=1     # 1 ms added to each adapter call, as a database over the network would
pnpm bench --users=100000 --closed-window # a send window that excludes the current hour
pnpm bench --detail                       # also the calls by store function
```

`scripts/bench.ts`, not part of `pnpm test`. Each configuration runs in its own process (memory peaks are its own). Nothing leaves the machine: in-memory databases, a `send` that resolves at once.

**Machine**: Apple M4 Pro, 24 GB, macOS (Darwin 27.0); Node 26.10.0; better-auth 1.7.7. PGlite is Postgres compiled to wasm, in the same process: there is no network round trip, so wall times are a floor. The `--latency=1` runs show what round trips add.

## The base

Per 100k users: signups spread over 400 days, 90% verified; `search` and `first_search` activity on 40% of them (80k activity rows); 2.2% unsubscribed (all, one sequence, or suppressed); 2,000 organizations with an owner and a member; about 4,900 historical send rows over 400 days (about half older than the 180 day retention), and a quarter of the welcome emails due now already sent.

Sequences, all `live`, `maxPerRun` and `dailyBudget` high enough not to hide work, a `send` that resolves at once:

- `welcome`: `on("signup")`, steps at 5 and 10 days, `stopWhen: on("first_search")`, a `stillEligible` that returns true (counted as "callbacks");
- `comeback`: `last("search")`, one step at 10 days;
- `org-onboarding`: `scope: "organization"`, `on("organization.created")`, one step at 3 days.

With the default 48h grace, about 2.5% of users fall in a scan window and 1.8% have a step due: 1,781 rows at 100k.

## Before and after

Before: commit `7f5c3c8`. After: this change (checks read in chunks, see below). PGlite unless stated, with the index on `user.createdAt`.

The 10k and 100k rows were measured again after the review fixes (stop events read again before sending, the rows left checked again past 5 s, see "The re-check window"); the cold 100k wall time is the median of three runs (893, 1,012 and 1,031 ms; the claim phase, whose code did not change, moved from 560 to 612 to 711 ms between those runs, so most of the gap with the first measurement, 815 ms, is the machine). Adapter calls vary by a few between runs (3,539 to 3,547 cold, 84 to 89 warm): the seed is dated from the current time. The rows marked * were not measured again; expect the same small rise in calls (one more read per chunk of a sequence with stop events, about +0.5%).

| scale | run | wall ms before | after | adapter calls before | after | heap peak MB before | after |
|---|---|---:|---:|---:|---:|---:|---:|
| 10k | cold (181 due, 115 sent) | 194 | 189 | 997 | 387 | 56 | 56 |
| 10k | warm | 17 | 11 | 77 | 21 | 43 | 38 |
| 100k | cold (1,781 due, 1,087 sent) | 1,768 | 1,012 | 9,449 | 3,547 | 66 | 62 |
| 100k | warm | 153 | 79 | 747 | 89 | 43 | 52 |
| 300k * | cold (5,465 due, 3,333 sent) | 7,971 | 2,581 | 28,953 | 10,755 | 67 | 71 |
| 300k * | warm | 622 | 288 | 2,257 | 218 | 66 | 59 |
| 100k, 1 ms per call | cold | 14,293 | 5,697 | 9,450 | 3,547 | 64 | 64 |
| 100k, 1 ms per call | warm | 1,182 | 126 | 748 | 89 | 60 | 58 |
| 100k, send window closed * | each run (0 sent) | 491 | 183 | 3,281 | 180 | 75 | 33 |
| 100k, node:sqlite * | cold | 1,070 | 457 | 9,449 | 3,530 | 57 | 57 |
| 100k, node:sqlite * | warm | 84 | 48 | 747 | 84 | 60 | 31 |

Peak RSS is 0.5 to 1.8 GB on PGlite and about 0.4 GB on node:sqlite, before and after alike: it is the in-process database, not the engine (the JS heap stays under 75 MB at every scale).

### Where the time goes (100k, cold)

Database time by phase: the sum of adapter call durations (calls made in parallel each count).

| phase | calls before | after | ms before | after |
|---|---:|---:|---:|---:|
| scan (candidates in the window) | 10 | 10 | 21 | 23 |
| page batch (send keys; before: also users and unsubscribes) | 23 | 9 | 49 | 12 |
| row checks (sent since the anchor, stop activity, budget, then the re-read of unsubscribes, users, start and stop activity, organizations) | 6,151 | 263 | 1,167 | 345 |
| claim, send, finish (create, twin check, update: 3 per send) | 3,261 | 3,261 | 608 | 612 |
| lock, stuck count, retention purge | 4 | 4 | 3 | 3 |

Before, the checks cost 3.5 adapter calls per due row; after, about 8 per chunk of 50 rows. What is left is 3 calls per email sent, which the no-duplicate guarantee needs (the claim's insert, the twin check, the final status).

### Admin endpoints (after both runs)

| endpoint | 100k before | after | 300k before | after |
|---|---|---|---|---|
| `GET /nudge/admin/sequences` | 12 ms, 6 calls | 11 ms, 6 calls | 30 ms, 6 calls | 27 ms, 6 calls |
| `GET /nudge/admin/plan` | 155 ms, 744 calls | 77 ms, 86 calls | 600 ms, 2,254 calls | 290 ms, 215 calls * |
| `GET /nudge/admin/sends` | 4 ms, 9 calls | 5 ms, 9 calls | 6 ms, 9 calls | 6 ms, 9 calls |

The plan evaluates every sequence like a run without sending, so it gained what the run gained.

### The index on `user.createdAt`

A `signup` sequence scans `user.createdAt` on every run. The plugin's schema does not declare an index on it, although Better Auth would create one: `user` is the project's table. A plugin index there would build without `CONCURRENTLY` on Postgres (blocking signups and updates while it builds), could duplicate an index the project already has under another name, and on MongoDB, whose adapter creates indexes before the first write to a collection in each process, a name clash would fail every write to `user`, signups included. The README asks the project to add it (`CREATE INDEX CONCURRENTLY` on Postgres, with the SQLite, MySQL, Drizzle and Prisma equivalents); the bench creates it itself, the same way, unless `--no-user-index`.

| scan of 2 to 3 sequences, all pages | with index | without |
|---|---:|---:|
| node:sqlite, 100k, warm * | 13 ms | 55 ms |
| PGlite, 100k, warm | 20 ms | 36 ms |
| PGlite, 300k, warm * | 115 ms | 169 ms |

On Postgres the gain depends on the window: the scan pages by user id (`ORDER BY id LIMIT 500`, keyset on the id), so when the window holds a large share of the table, the planner walks the primary key and filters, and the scan reads the whole user table once per run (EXPLAIN on 300k users with signups over 400 days: `Index Scan using user_pkey`, 25,592 rows removed by the filter for the first 500). When the window is a small share (signups over 4,000 days), it takes `Bitmap Index Scan on user_createdAt_idx` (1.1 ms against 9.8 ms). See "Left alone" below.

## What changed

**Checks in chunks.** A page of 500 candidates reads its send keys in one batch, as before. Its rows that need checking are then checked 50 at a time on one batched read (users, unsubscribes, this sequence's sends to them since the oldest anchor, the stop conditions' activity, the daily budget), then the rows of the chunk that passed are read again in one batch (unsubscribes and suppression, users, the start activity, organizations and members) right before they are sent, one at a time, as before. Before, each due row made up to 6 queries of its own.

**The re-check window.** Before, each row's unsubscribes, user and stop events were read again right before its own send. Now a row is re-checked on data read after its own checks (and its `canReceive`, `stillEligible` and stop functions): unsubscribes and suppression, the user (still verified, for marketing), the start and stop events, the organization and its members. At that re-check, everything the row stands on is at most 49 sends old and at most 5 seconds old, measured from the chunk's read with `performance.now()`: once 5 s have passed, the rows not yet sent are checked again from scratch on a new read, callbacks included. Only the first row of a chunk can stand on older answers, when its own callbacks take more than 5 s (checking it again would take as long). The 5 s end at the re-check: rendering the template and claiming the row come after it. The checks of a chunk also stop after 5 s (slow callbacks), so a run never goes more than about 5 s plus one row's callbacks without yielding to its deadline and lock heartbeat. Concretely: an unsubscribe or a stop event that lands while the previous emails of the same chunk are being sent, less than 5 s after the chunk was read, does not stop that email; the next run sees it. Checking again past 5 s costs one more chunk read and the callbacks of the rows left; with a `send` that resolves at once the bench never reaches it.

**Counted in the chunk.** Since a chunk is checked before its emails go, a row that passes counts for the rows after it in the same chunk: its marketing email against the person's daily budget (live), and its step against "already sent since the anchor". When that email ends up not sent (a later re-check or a failed send), a later row of the same person in the same chunk waits for the next run: missed rather than sent twice or over budget. Across chunks, each chunk reads what the previous ones sent, and "already sent" counts every send that may have left: sent, still `claimed` (a crash mid-send) or failed for good (a timeout, `retryable: false`). A key the run already tried is not tried again in the same run, even when `candidates()` returns its row twice.

**The user index.** Not in the plugin schema: the README asks the project to create it, see above.

## Left alone, measured

- **Claim, send, finish**: 3 calls per email (insert, twin check, status). The twin check is the last guard when the unique index is missing, and the final update records what left; both stay.
- **The signup scan on Postgres reads the whole user table once per run when the window is wide** (see the index section): about 10 ms per 30k users on PGlite, 115 ms at 300k, roughly half of a warm run at that scale and linear in users. Paging by `(createdAt, id)` instead of `id` would let the index serve every page, but it needs a time cursor with ties handled by id (Better Auth's adapter sorts on one field), and without the index it would scan the table once per page instead of once per run. Not worth it at the measured scales; worth it past a few million users.
- **Callbacks outside the send window**: with the window closed, each run still runs `stillEligible` (and `canReceive`, stop functions) for every due row before it reaches `outside_hours`: 360 calls per run at 100k. The database side is now 180 calls per run (was 3,281). Checking the window first would skip them, but every row due at night would then be reported `outside_hours` instead of `stopped` or `not_eligible`, and the admin's "stopped now" reads those reasons.
- **Retention purge and stuck count**: one `deleteMany` and one `count` on indexed fields, 1 to 7 ms with half of 5,000 rows purged.
- **The admin's sequences and sends endpoints**: a constant 6 to 9 calls, under 30 ms at 300k.
- **Rows skipped earlier are evaluated again every run** while their step is in grace (a `stopped` row is checked for 48 h of runs): that is reconciliation, and it now costs a chunk read per 50 rows.
