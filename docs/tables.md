# Tables

better-nudge adds four tables to your database. It never adds a column or an index to Better Auth's own tables.

| Table | One row is | Written by |
|---|---|---|
| `nudgeActivity` | One event of one person (or one organization): when it first and last happened, and how often | `signup` is read from `user`; `login`, `email_verified`, the organization events and your `track` calls write here |
| `nudgeSend` | One email: sent, recorded in dry run, failed, or claimed and in flight | Each run |
| `nudgeSetting` | The mode an admin chose for one sequence, or the run lock | The admin, each run |
| `nudgeUnsubscribe` | One opt-out of one person: from one sequence, from all marketing, or a suppressed address | The person, the unsubscribe page, the admin, the bounce webhook |

## Create them

Use the Better Auth CLI (1.7 or later), on Node 22 or later:

```bash
npx auth@latest generate   # writes the schema for your ORM
npx auth@latest migrate    # or applies it directly (Kysely adapter)
```

The CLI loads your auth config, so it may connect to the database your environment points to: run it with a local or empty database URL. Without the CLI, take the tables from `nudgeSchema` (exported from `better-nudge`) and keep every unique index.

Do not use the old `@better-auth/cli` (1.4): it drops the plugin's indexes, and the no-duplicate guarantee relies on the unique keys. If the unique index on `nudgeSend.key` is missing, a claim that finds a twin row is not sent and logs an error: at most one of the two emails goes out, and it can be none. If the one on `nudgeSetting.sequence` is missing, the run lock is not exclusive: two overlapping runs may both evaluate, and the daily budget is no longer guaranteed.

## Index `user.createdAt`

A sequence that starts on `signup` scans `user.createdAt` on every run. The plugin does not add this index, because `user` is your table: an index there is yours to name and to build at a quiet moment. On SQLite it made the scan 4 times faster at 100,000 users; Postgres uses it while the window (longest step plus grace) holds a small share of your users, and otherwise walks the primary key, once per run ([benchmarks](benchmarks.md)).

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

## nudgeActivity

| Column | Type | What |
|---|---|---|
| `key` | string | `<userId>:<event>`, or `org:<organizationId>:<event>`. Unique |
| `userId` | string, optional | The person. References `user.id`, deleted with the user |
| `organizationId` | string, optional | The organization, for an organization event. No foreign key: the organization table may not exist |
| `event` | string | The event name |
| `firstAt` | date | First time it happened (what `on(event)` anchors on) |
| `lastAt` | date | Latest time (what `last(event)` anchors on) |
| `count` | number | How many times |
| `lastData` | json, optional | The `data` of the latest `track` call, given to templates as `data` |

Indexes: the unique `key`; `(event, lastAt)` and `(event, firstAt)` for the scan of activity sequences; `organizationId` for organization sequences and the organization delete hook; `userId` for the export, the admin's People tab and the account deletion cascade.

## nudgeSend

| Column | Type | What |
|---|---|---|
| `key` | string | The dedupe key: `mode:sequence:step:user:anchor`, with the organization before the user in an organization sequence and the `ref` after it when `candidates()` gave one. Unique |
| `userId` | string | The recipient. References `user.id`, deleted with the user |
| `organizationId` | string, optional | The organization the email was about |
| `ref` | string, optional | The object the email was about, when `candidates()` gave a `ref` |
| `sequence`, `step` | string | The sequence id and the step id |
| `anchor` | date | The moment the step's delay counted from |
| `mode` | string | `live` or `dry_run` |
| `category` | string | `marketing` or `transactional` |
| `status` | string | `claimed`, `sent`, `failed` or `dry_run` |
| `retryable` | boolean | Whether a failed row may be tried again |
| `attempts` | number | Tries so far (3 at most) |
| `to`, `subject` | string | The address and subject it went to |
| `providerId` | string, optional | The provider's message id |
| `error` | string, optional | Why it failed (first line, 200 characters at most) |
| `createdAt` | date | When the row was claimed |
| `sentAt` | date, optional | When the provider accepted it |

Indexes: the unique `key`; `(userId, sentAt)` for the daily budget; `createdAt` for retention; `(sequence, createdAt)` and `(status, createdAt)` for the admin's 30 day counts and the Sent tab.

## nudgeSetting

| Column | Type | What |
|---|---|---|
| `sequence` | string | The sequence id, or `$lock`. Unique |
| `mode` | string | `off`, `dry_run` or `live`: the admin's choice, which overrides the `mode` in code |
| `updatedAt` | date | When it changed; for the lock, the run's last heartbeat |
| `updatedBy` | string | The admin's user id; for the lock, the id of the run holding it |

It has two jobs. A row per sequence keeps the mode an admin chose. The row `$lock` is the run lock: a run creates it, refreshes `updatedAt` as it goes, and deletes it at the end. A second run finds it and returns `locked: true`. A lock untouched for `maxRunMs` plus 60 seconds belongs to a crashed run and is taken over; the old run, if it was only slow, sees at its next heartbeat that it lost the lock and stops (`stoppedBy: "lockLost"`).

## nudgeUnsubscribe

| Column | Type | What |
|---|---|---|
| `key` | string | `<userId>:<scope>`. Unique |
| `userId` | string | The person. References `user.id`, deleted with the user |
| `scope` | string | A sequence id, `all` (all marketing), or `suppressed` |
| `reason` | string, optional | `user`, `one_click`, `admin`, `bounce`, `complaint`, or your own |
| `createdAt` | date | When |

Indexes: the unique `key`; `userId`, read for every chunk of a run.

It has two jobs too. A sequence id or `all` is a person's own choice, which they can undo when signed in. `suppressed` is the suppression list: a bounce, a complaint or an admin's decision. A suppressed address gets nothing, transactional emails included, and the person cannot lift it.

## What is deleted, and when

- **Account deletion** removes the person's activity, sends and unsubscribes, through the foreign keys (`onDelete: "cascade"`). Deleting an organization through the organization plugin's route removes its activity. `nudgeSetting` holds no personal data beyond the id of the admin who changed a mode.
- **Retention** (default 365 days, or the minimum when that is longer; see [GDPR](gdpr.md)) runs at the end of each run: send rows older than it are deleted, and the `lastData` of activity not seen since is cleared. Activity dates and counts stay, so a later occurrence is not mistaken for a first one. `retention: false` keeps everything until the account is deleted.

## Rename tables or columns

Like any Better Auth plugin, through the `schema` option:

```ts
nudge({
  // ...
  schema: { nudgeSend: { modelName: "nudge_sends" } },
});
```

See [`examples/readme/options.ts`](https://github.com/Benoitded/better-nudge/blob/main/examples/readme/options.ts).
