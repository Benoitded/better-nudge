import type { BetterAuthClientPlugin } from "better-auth/client";
import { NUDGE_ERROR_CODES } from "./errors";
import type { nudge } from "./plugin";
import { VERSION } from "./version";

/**
 * The Better Auth client plugin for nudge: typed `authClient.nudge.*` calls inferred from the server routes.
 * @returns The client plugin.
 */
export const nudgeClient = () =>
  ({
    id: "nudge",
    version: VERSION,
    $InferServerPlugin: {} as ReturnType<typeof nudge>,
    $ERROR_CODES: NUDGE_ERROR_CODES,
    // The inferred client defaults to POST when it sends a body; these reads send none.
    pathMethods: {
      "/nudge/admin/sequences": "GET",
      "/nudge/admin/plan": "GET",
      "/nudge/admin/sends": "GET",
      "/nudge/admin/user": "GET",
      "/nudge/preferences": "GET",
    },
  }) satisfies BetterAuthClientPlugin;
