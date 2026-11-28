import { createAuthClient } from "better-auth/client";
import { nudgeClient } from "../dist/client.mjs";
import type { NudgeAdminClient } from "../dist/react/index.mjs";

// Compiled by tsconfig.exact.json (exactOptionalPropertyTypes) against the built types, which is what
// consumers get: the real client must fit without a cast. `pnpm typecheck` builds first.
export const real: NudgeAdminClient = createAuthClient({
  baseURL: "http://localhost:3000",
  plugins: [nudgeClient()],
});
