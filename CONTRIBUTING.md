# Contributing

Thanks for helping. Issues and pull requests are welcome on [GitHub](https://github.com/Benoitded/better-nudge).

## Set up

```bash
git clone https://github.com/Benoitded/better-nudge.git
cd better-nudge
pnpm install
pnpm test
```

You need Node 22.5 or later to develop (the published plugin runs on Node 20). No database server is needed: the tests run on PGlite (Postgres in WebAssembly) and on Node's built-in SQLite, through Better Auth's Kysely adapter by default and its Drizzle and Prisma adapters on demand:

```bash
pnpm test                              # Kysely on PGlite
NUDGE_TEST_DB=sqlite pnpm test         # Kysely on node:sqlite
NUDGE_TEST_DB=drizzle-pg pnpm test     # Drizzle on PGlite
NUDGE_TEST_DB=prisma-sqlite pnpm test  # Prisma on a SQLite file (the client is generated before the run, offline)
```

The Drizzle and Prisma schemas in `tests/fixtures/` are what `npx auth generate` writes for the pinned `better-auth`, with `user.role` and `user.banned` added (some tests use them) and Better Auth's `organization()` plugin (the organization tests), and their migrations. Regenerate them when `better-auth` or the plugin schema changes, from a config that uses `drizzleAdapter({}, { provider: "pg" })` or `prismaAdapter({}, { provider: "sqlite" })` with those two `additionalFields` and `plugins: [nudge(...), organization()]`:

```bash
npx auth@<better-auth version> generate --config <config> --output tests/fixtures/drizzle/schema.ts --yes
npx drizzle-kit generate --dialect postgresql --schema tests/fixtures/drizzle/schema.ts --out tests/fixtures/drizzle --name init
npx auth@<better-auth version> generate --config <config> --output tests/fixtures/prisma/schema.prisma --yes
npx prisma migrate diff --from-empty --to-schema tests/fixtures/prisma/schema.prisma --script -o tests/fixtures/prisma/migration.sql
```

Delete the old `tests/fixtures/drizzle` migration first (and if `npx drizzle-kit` asks for a newer `drizzle-orm`, run it from a scratch project that installs `drizzle-kit` next to the pinned `drizzle-orm`), and keep the `output` line of the Prisma generator (the CLI leaves it out). `prisma migrate diff` needs Prisma's schema engine and a `prisma.config.ts` with a SQLite `datasource.url`; the tests need neither.

## Before opening a pull request

```bash
pnpm lint && pnpm typecheck && pnpm test && NUDGE_TEST_DB=sqlite pnpm test
NUDGE_TEST_DB=drizzle-pg pnpm test && NUDGE_TEST_DB=prisma-sqlite pnpm test && pnpm build && pnpm check:exports
```

- Add a test that fails without your change.
- If you change the public API, update `README.md`, its compiled twin in `examples/readme/`, and `CHANGELOG.md`.
- If you change the admin or the preferences UI, run `pnpm screenshots` and include the new images.
- Read [`AGENTS.md`](AGENTS.md): it lists the invariants a change must keep, the first being "never send the same email twice".

## Reporting a bug

Say which Better Auth version and database adapter you use, the sequence definition, and the run report (`auth.api.nudgeRun()` returns it). For a security issue, see [`SECURITY.md`](SECURITY.md) instead.
