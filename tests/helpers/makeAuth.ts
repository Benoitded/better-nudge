import type { BetterAuthOptions } from "better-auth/types";
import type { NudgeOptions } from "../../src/types";
import { makePgAuth } from "./pgAuth";

/**
 * Starts Better Auth on PGlite, or on the database `NUDGE_TEST_DB` names: `sqlite` (Kysely on node:sqlite),
 * `drizzle-pg` (Drizzle adapter on PGlite) or `prisma-sqlite` (Prisma adapter on a SQLite file).
 * @param options - The nudge plugin options.
 * @param extra - Extra Better Auth options merged on top (optional).
 * @returns The auth instance, its adapter and a close function.
 */
export async function makeAuth(options: NudgeOptions, extra?: Partial<BetterAuthOptions>) {
  // Imported on demand: node:sqlite needs Node 22.5, and the PGlite suite also runs on Node 20.
  switch (process.env.NUDGE_TEST_DB) {
    case "sqlite":
      return (await import("./sqliteAuth")).makeSqliteAuth(options, extra);
    case "drizzle-pg":
      return (await import("./drizzleAuth")).makeDrizzleAuth(options, extra);
    case "prisma-sqlite":
      return (await import("./prismaAuth")).makePrismaAuth(options, extra);
    default:
      return makePgAuth(options, extra);
  }
}
