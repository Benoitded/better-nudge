import type { BetterAuthClientPlugin } from "better-auth/client";
import type { nudge } from "./plugin";

/**
 * The Better Auth client plugin for nudge: typed `authClient.nudge.*` calls inferred from the server routes.
 * @returns The client plugin.
 */
export const nudgeClient = () =>
  ({
    id: "nudge",
    $InferServerPlugin: {} as ReturnType<typeof nudge>,
    // The inferred client defaults to POST when it sends a body; these reads send none.
    pathMethods: {
      "/nudge/admin/sequences": "GET",
      "/nudge/admin/plan": "GET",
      "/nudge/admin/sends": "GET",
    },
  }) satisfies BetterAuthClientPlugin;
