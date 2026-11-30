import { execFileSync } from "node:child_process";

/** Vitest global setup for `NUDGE_TEST_DB=prisma-sqlite`: generates the Prisma client once, offline. */
export default function setup() {
  execFileSync("node_modules/.bin/prisma", ["generate", "--schema", "tests/fixtures/prisma/schema.prisma"], {
    stdio: "inherit",
    env: { ...process.env, CHECKPOINT_DISABLE: "1", PRISMA_HIDE_UPDATE_MESSAGE: "1" },
  });
}
