import { defineConfig } from "vitest/config";

// Each PGlite test file boots a wasm Postgres and runs the migrations: ~0.6 s alone, ~2.8 s with 4 workers,
// ~10.7 s with 14 (CPU contention), which tripped the 10 s hook timeout. So cap workers, and give the
// timeouts a wide margin over the capped boot time.
export default defineConfig({
  test: {
    include: ["tests/**/*.test.{ts,tsx}"],
    maxWorkers: 4,
    testTimeout: 30_000,
    hookTimeout: 30_000,
    globalSetup: process.env.NUDGE_TEST_DB === "prisma-sqlite" ? ["tests/helpers/prismaSetup.ts"] : [],
  },
});
