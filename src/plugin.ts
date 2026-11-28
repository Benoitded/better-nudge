import type { BetterAuthPlugin } from "better-auth/types";
import { track } from "./activity";
import { validateSequences } from "./define";
import { trackEndpoints } from "./endpoints/track";
import { unsubscribeEndpoints } from "./endpoints/unsubscribe";
import { nudgeSchema } from "./schema";
import { createStore } from "./store";
import type { NudgeOptions } from "./types";

const logFailure = (what: string, err: unknown) => console.error(`[better-nudge] could not record ${what}`, err);

/**
 * The better-nudge Better Auth plugin: schema, activity endpoints and the login / email_verified hooks.
 * @param options - The nudge options; sequences are validated here and throw on the first problem.
 * @returns The plugin, with its options kept for the engine and endpoints.
 */
export function nudge(options: NudgeOptions) {
  validateSequences(options.sequences);
  return {
    id: "nudge",
    schema: nudgeSchema,
    options,
    endpoints: { ...trackEndpoints(), ...unsubscribeEndpoints(options) },
    init(ctx) {
      // Better Auth runs `after` hooks once the surrounding transaction has committed, and the store
      // relies on a failed insert being re-read, which a Postgres transaction cannot do: so use the root adapter.
      const store = createStore(ctx.adapter);
      return {
        options: {
          databaseHooks: {
            session: {
              create: {
                after: async (session) => {
                  try {
                    await track(store, session.userId, "login");
                  } catch (err) {
                    logFailure("login", err);
                  }
                },
              },
            },
            user: {
              update: {
                after: async (user) => {
                  try {
                    if (user?.emailVerified && !(await store.getActivity(user.id, "email_verified"))) {
                      await track(store, user.id, "email_verified");
                    }
                  } catch (err) {
                    logFailure("email_verified", err);
                  }
                },
              },
            },
          },
        },
      };
    },
    $Infer: {},
  } satisfies BetterAuthPlugin;
}
