# src/engine

The reconciliation engine. Nothing here keeps per-user state between runs: every run reads the database, works out what is due, checks again right before sending, and leaves a row under a unique key. Read the root `AGENTS.md` first.

| File          | What                                                                                                                 |
| ------------- | -------------------------------------------------------------------------------------------------------------------- |
| `due.ts`      | `scanWindow` (which anchors a run must read) and `dueStep` (the highest step due and still inside `grace`)           |
| `evaluate.ts` | candidates in pages, the chunked checks, the re-read before sending, `sendKey`, `resolveOptions`                     |
| `run.ts`      | `runNudges` (lock, deadline, `maxPerRun`, delivery, retention, report) and `planNudges` (the admin's read-only plan) |

## One run

```
acquire the lock ── taken and fresh? ──> { locked: true }, nothing else
      │
      ▼  per sequence, in config order
candidates: start event or candidates(), pages of PAGE = 500
      │
      ▼  dueStep(anchor): no step due inside grace -> row dropped
chunk of CHUNK = 50 rows, one batched read (users, unsubscribes, sends since the anchor, stop activity, budget)
      │
      ▼  check each row (the project's callbacks run here)
rows that pass: one more batched read right before sending (readFresh), recheck each row
      │
      ▼
store.claimSend(key)  ── unique index ──> taken: already_sent
      │
      ▼
render (failure: failed, never retried) ── dry_run: finish as dry_run
      │
      ▼
send() with sendTimeoutMs ──> finishSend: sent | failed (retryable or not)
      │
      ▼  after the last sequence
count stuck rows, apply retention, release the lock, log the report as one JSON line
```

## Miss rather than send twice

An email that may have left is never sent again. Only a `send` that throws stays retryable, at most `MAX_ATTEMPTS` (3), and never when the error carries `retryable: false`. A timeout, a crash mid-send and a row stuck in `claimed` are never retried. `finishSend` after a successful send sits outside the `try`: failing to record a send that left must not make it retryable.

## The send key

`sendKey(mode, sequence, stepId, userId, anchor, organizationId?, ref?)` gives `mode:sequence:step:user:anchorSeconds`. An organization sequence puts `organization:user` in place of `user`. A `ref` from `candidates()` is appended after the user. Keys without a ref or an organization never change shape: changing them would resend to everyone inside grace. The anchor is in whole seconds because some databases drop milliseconds.

## Sent since the anchor

`candidates()` may derive an anchor from `now`, so its key changes every run. To catch that, a row is also `already_sent` when a send of the same step to the same person was created after the row's anchor and may have left (`sent`, `dry_run`, `claimed`, or `failed` not retryable). In an organization sequence only that organization's sends count. With a `ref`, only that ref's sends count: two invoices of one person each get their email. A row that passes in a chunk counts for the rows after it (`batch.passed`).

## Re-check right before sending

Between the chunk's read and the send, the project's callbacks run and earlier rows are sent, so the data may be old. The rules:

- The rows of a chunk that pass are read again in one batch right before the first of them is sent: unsubscribes, suppression, the user (verified, for marketing), the start activity and the `stopWhen` activity, and in an organization sequence the organization and its members.
- A row is never sent on data more than `CHUNK_MS` (5 s) old, timed with `performance.now()`. Past that, the rows not yet sent go back for a new read, callbacks included. The first row checked is the exception: its own callbacks may be what took the time.
- The 5 s end at the re-check. Rendering and claiming come after it.
- A row that passes counts for the rows after it in the same chunk (daily budget, sent since the anchor). If its email then fails, it holds the next ones back; it never doubles them.
- A key is yielded at most once per run (`attempted`).

Measure with `pnpm bench` before changing `CHUNK` or `CHUNK_MS`. The numbers and the method are in `docs/benchmarks.md`.

## The run lock

- `acquireLock` writes the `$lock` row of `nudgeSetting` (unique on `sequence`). Without that unique index there is no lock at all.
- The heartbeat `refreshLock` runs at most every `min(10 s, maxRunMs / 10)`, before a row.
- A lock untouched for `maxRunMs + 60 s` is presumed dead and taken over.
- `refreshLock` returns `false` when another run took the lock over: the run stops with `stoppedBy: "lockLost"`. Other stops: `"deadline"` (`maxRunMs`) and `"maxPerRun"` (live claims only).
- The lock is released in `finally`, only if this run still holds it.

## Retention

At the end of a run, with `retentionMs` from `resolveOptions` (365 days by default, or the minimum when longer; `null` for `retention: false`): send rows created before the cutoff are deleted (`report.purged`), and the `lastData` of activity last seen before it is cleared. Activity rows themselves stay: deleting one would make a later occurrence count as a first one. A failing count or purge leaves its report field undefined and the run's sends stand.

## Tests

`tests/evaluate.test.ts` and `tests/run.test.ts`. Anything about uniqueness, concurrency or the lock runs on a real database (`makeAuth`), never the memory adapter. Run the four databases before saying it works (root `AGENTS.md`).
