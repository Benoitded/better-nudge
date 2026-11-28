import { mergeSchema } from "better-auth/db";
import type { BetterAuthPlugin } from "better-auth/types";
import { track } from "./activity";
import { NAME_RE, ValidationError, validateRetention, validateSendWindow, validateSequences } from "./define";
import { adminEndpoints } from "./endpoints/admin";
import { preferencesEndpoints } from "./endpoints/preferences";
import { runEndpoints } from "./endpoints/run";
import { trackEndpoints } from "./endpoints/track";
import { unsubscribeEndpoints } from "./endpoints/unsubscribe";
import { nudgeSchema } from "./schema";
import { createStore } from "./store";
import type { NudgeOptions } from "./types";

const RESERVED_EVENTS = new Set(["signup", "login", "email_verified"]);
const logFailure = (what: string, err: unknown) => console.error(`[better-nudge] could not record ${what}`, err);

/**
 * The better-nudge Better Auth plugin: schema, activity endpoints and the login / email_verified hooks.
 * @param options - The nudge options; sequences are validated here and throw on the first problem.
 * @returns The plugin, with its options kept for the engine and endpoints.
 */
export function nudge(options: NudgeOptions) {
  if (typeof options.secret !== "string" || options.secret.length < 32) {
    throw new Error("nudge secret must be at least 32 characters");
  }
  if (options.cronSecret !== undefined && (typeof options.cronSecret !== "string" || options.cronSecret.length < 16)) {
    throw new Error("nudge cronSecret must be at least 16 characters");
  }
  for (const e of options.clientEvents ?? []) {
    if (!NAME_RE.test(e)) throw new ValidationError(`invalid event name: ${e}`);
    if (RESERVED_EVENTS.has(e)) throw new ValidationError(`clientEvents cannot contain reserved event ${e}`);
  }
  validateSequences(options.sequences);
  validateSendWindow(options);
  validateRetention(options);
  return {
    id: "nudge",
    // mergeSchema writes into the object it gets: clone, so two instances never share renamed tables.
    schema: mergeSchema(structuredClone(nudgeSchema), options.schema),
    options,
    endpoints: {
      ...trackEndpoints(options),
      ...unsubscribeEndpoints(options),
      ...runEndpoints(options),
      ...adminEndpoints(options),
      ...preferencesEndpoints(options),
    },
    init(ctx) {
      // Better Auth runs `after` hooks once the surrounding transaction has committed, and the store
      // relies on a failed insert being re-read, which a Postgres transaction cannot do: so use the root adapter.
      const store = createStore(ctx.adapter);
      // Better Auth's update hooks get no where clause, so the previous emailVerified cannot be read. An update
      // counts as the verification when its own payload sets emailVerified to true; `before` notes it under the
      // request context (shared with `after`), so a verified user who only changes their name records nothing.
      // shortcut: two concurrent server-side updates outside a request share one slot, upgrade if that shows up.
      const verifying = new WeakMap<object, number>();
      const outsideRequest = {};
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
                before: async (data, context) => {
                  if (data.emailVerified !== true) return;
                  const slot = context ?? outsideRequest;
                  verifying.set(slot, (verifying.get(slot) ?? 0) + 1);
                },
                after: async (user, context) => {
                  const slot = context ?? outsideRequest;
                  const pending = verifying.get(slot) ?? 0;
                  if (pending === 0) return;
                  verifying.set(slot, pending - 1);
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
