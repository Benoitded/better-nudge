import { PGlite } from "@electric-sql/pglite";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import type { BetterAuthOptions, DBAdapter } from "better-auth/types";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { nudge } from "../../src/plugin";
import type { NudgeOptions } from "../../src/types";
import * as schema from "../fixtures/drizzle/schema";

/**
 * Starts Better Auth with the nudge plugin on the Drizzle adapter over a fresh in-memory PGlite.
 * The schema is the one `npx auth generate` writes, migrated with the SQL `drizzle-kit generate` made from it
 * (`tests/fixtures/drizzle/schema.ts` and `tests/fixtures/drizzle/`, see CONTRIBUTING.md to regenerate them).
 * @param options - The nudge plugin options.
 * @param extra - Extra Better Auth options merged on top (optional). The fixture has `user.role` and `user.banned`.
 * @returns The auth instance, its adapter, and a close function.
 */
export async function makeDrizzleAuth(options: NudgeOptions, extra?: Partial<BetterAuthOptions>) {
  const client = new PGlite();
  const db = drizzle({ client, schema });
  await migrate(db, { migrationsFolder: new URL("../fixtures/drizzle", import.meta.url).pathname });
  const auth = betterAuth({
    secret: "test-secret-test-secret-test-secret",
    baseURL: "http://localhost:3000",
    database: drizzleAdapter(db, { provider: "pg", schema }),
    plugins: [nudge(options)],
    ...extra,
  });
  const { adapter } = await auth.$context;
  return { auth, adapter: adapter as DBAdapter, close: () => client.close() };
}
