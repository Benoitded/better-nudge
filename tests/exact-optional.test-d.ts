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

// The plugin registers its type with Better Auth: getPlugin("nudge") is the plugin itself, not a generic one.
import type { AuthContext } from "@better-auth/core";
import type { nudge } from "../dist/index.mjs";

declare const authContext: AuthContext;
export const registered: ReturnType<typeof nudge> | null = authContext.getPlugin("nudge");
// @ts-expect-error the registered type has the plugin's own endpoints, so a missing one is an error
authContext.getPlugin("nudge")?.endpoints.nudgeNope;
