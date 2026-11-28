import type { BetterAuthOptions } from "better-auth/types";
import type { NudgeOptions } from "../../src/types";
import { makePgAuth } from "./pgAuth";

/**
 * Starts Better Auth on PGlite, or on SQLite when `NUDGE_TEST_DB=sqlite`.
 * @param options - The nudge plugin options.
 * @param extra - Extra Better Auth options merged on top (optional).
 * @returns The auth instance, its adapter and a close function.
 */
export async function makeAuth(options: NudgeOptions, extra?: Partial<BetterAuthOptions>) {
  if (process.env.NUDGE_TEST_DB !== "sqlite") return makePgAuth(options, extra);
  // Imported on demand: node:sqlite needs Node 22.5, and the PGlite suite also runs on Node 20.
  const { makeSqliteAuth } = await import("./sqliteAuth");
  return makeSqliteAuth(options, extra);
}
