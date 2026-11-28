import { createAuthClient } from "better-auth/client";
import { nudgeClient } from "../dist/client.mjs";
import type { NudgeAdminClient } from "../dist/react/index.mjs";

// Compiled by tsconfig.exact.json (exactOptionalPropertyTypes) against the built types, which is what
// consumers get: the real client must fit without a cast. `pnpm typecheck` builds first.
export const real: NudgeAdminClient = createAuthClient({
  baseURL: "http://localhost:3000",
  plugins: [nudgeClient()],
});

// A typed step: data is Partial<D>, an unknown field is an error.
import { step } from "../dist/index.mjs";

step<{ city: string }>("1d", { id: "x", template: ({ data }) => ({ subject: data.city ?? "", text: "" }) });
// @ts-expect-error nope is not a field of the data
step<{ city: string }>("1d", { id: "x", template: ({ data }) => ({ subject: data.nope ?? "", text: "" }) });
