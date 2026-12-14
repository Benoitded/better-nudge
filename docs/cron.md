# Cron

`GET` or `POST /api/auth/nudge/run` with `Authorization: Bearer <cronSecret>` runs every sequence and returns a report. No body is needed. Without `cronSecret` the route answers 401 `cron route disabled: set cronSecret`. `cronSecret` is separate from the link key: the cron credential can be rotated at will, the key that signs emails cannot.

Run it every 5 to 15 minutes.

- **Vercel**: [Schedules](https://vercel.com/docs/schedules) in `vercel.json`, and `cronSecret` set to the project's `CRON_SECRET` (16+ characters, no trailing newline). Vercel sends `Authorization: Bearer $CRON_SECRET` by itself, and reads `CRON_SECRET` when a deployment goes live, so redeploy after changing it.

  ```json
  { "schedules": { "nudge": { "schedule": "*/15 * * * *", "path": "/api/auth/nudge/run" } } }
  ```

  Every 15 minutes is the shortest interval on the Hobby plan; Pro can go to `*/5`. The legacy `crons` key runs only once a day on Hobby and fails the deploy with anything more frequent (a daily run still works within the default 48h `grace`, but `sendWindow` is hit or miss: Hobby fires anywhere in the hour).
- **Coolify or any server**: a scheduled task running
  `curl -fsS -H "Authorization: Bearer $CRON_SECRET" https://app.example.com/api/auth/nudge/run`
- **GitHub Actions**: a workflow on `schedule: [{ cron: "*/10 * * * *" }]` with the same `curl`, the secret in `secrets.CRON_SECRET`.
- **Cloudflare Cron Triggers** and any scheduler running your own code: call the server-side API, which needs no header and no HTTP. See [`examples/cloudflare/worker.ts`](https://github.com/Benoitded/better-nudge/blob/main/examples/cloudflare/worker.ts) and [`examples/readme/run.ts`](https://github.com/Benoitded/better-nudge/blob/main/examples/readme/run.ts).

  ```ts
  const report = await auth.api.nudgeRun();
  ```

Runs may overlap: only one evaluates, the other returns `{ locked: true }` (see [Operations](operations.md#scaling)).

## The report

`startedAt`, `durationMs`, `locked`, `tripped`, `stoppedBy`, `perSequence` (`sent`, `dryRun`, `failed`, `skipped` by reason, `error`), `stuck` and `purged`.

- `stoppedBy` is `"deadline"` (past `maxRunMs`), `"maxPerRun"` (the circuit breaker) or `"lockLost"` (another run took the lock over after this one stopped refreshing it, which only happens with very slow callbacks). The next run picks up.
- `stuck` and `purged` are absent from a locked run and when counting or purging failed (the error is logged), never a false 0.
