import { DatabaseSync } from "node:sqlite";
import { betterAuth } from "better-auth";
import { getMigrations } from "better-auth/db/migration";
import type { BetterAuthOptions, DBAdapter } from "better-auth/types";
import { nudge } from "../../src/plugin";
import type { NudgeOptions } from "../../src/types";

/**
 * Starts Better Auth with the nudge plugin on a fresh in-memory SQLite (node:sqlite), migrated.
 * @param options - The nudge plugin options.
 * @param extra - Extra Better Auth options merged on top (optional).
 * @returns The auth instance, its adapter, and a close function (no raw `db`: raw checks stay on PGlite).
 */
export async function makeSqliteAuth(options: NudgeOptions, extra?: Partial<BetterAuthOptions>) {
  const db = new DatabaseSync(":memory:");
  const config = {
    secret: "test-secret-test-secret-test-secret",
    baseURL: "http://localhost:3000",
    database: db,
    plugins: [nudge(options)],
    ...extra,
  } satisfies BetterAuthOptions;
  const auth = betterAuth(config);
  await (await getMigrations(auth.options)).runMigrations();
  const { adapter } = await auth.$context;
  return { auth, adapter: adapter as DBAdapter, close: async () => db.close() };
}
