import { PGlite } from "@electric-sql/pglite";
import { betterAuth } from "better-auth";
import { getMigrations } from "better-auth/db/migration";
import type { BetterAuthOptions, DBAdapter } from "better-auth/types";
import { PGliteDialect } from "kysely-pglite-dialect";
import { nudge } from "../../src/plugin";
import type { NudgeOptions } from "../../src/types";

/**
 * Starts Better Auth with the nudge plugin on a fresh in-memory Postgres (PGlite), migrated.
 * Needed wherever `unique` must be enforced: the memory adapter ignores it.
 * @param options - The nudge plugin options.
 * @param extra - Extra Better Auth options merged on top (optional).
 * @returns The auth instance, its adapter, the PGlite database (raw checks in tests only), and a close function.
 */
export async function makePgAuth(options: NudgeOptions, extra?: Partial<BetterAuthOptions>) {
  const db = new PGlite();
  const config = {
    secret: "test-secret-test-secret-test-secret",
    baseURL: "http://localhost:3000",
    database: { dialect: new PGliteDialect(db), type: "postgres" as const },
    plugins: [nudge(options)],
    ...extra,
  } satisfies BetterAuthOptions;
  const auth = betterAuth(config);
  await (await getMigrations(auth.options)).runMigrations();
  const { adapter } = await auth.$context;
  // The adapter is typed by this exact config; the store takes the plain DBAdapter.
  return { auth, adapter: adapter as DBAdapter, db, close: () => db.close() };
}
