import { createAuthMiddleware } from "better-auth/api";
import { mergeSchema } from "better-auth/db";
import type { BetterAuthPlugin } from "better-auth/types";
import { track } from "./activity";
import {
  NAME_RE,
  ORGANIZATION_EVENTS,
  USER_EVENTS,
  ValidationError,
  validateRetention,
  validateSendWindow,
  validateSequences,
} from "./define";
import { adminEndpoints } from "./endpoints/admin";
import { preferencesEndpoints } from "./endpoints/preferences";
import { runEndpoints } from "./endpoints/run";
import { configProblem } from "./endpoints/shared";
import { trackEndpoints } from "./endpoints/track";
import { unsubscribeEndpoints } from "./endpoints/unsubscribe";
import { NUDGE_ERROR_CODES } from "./errors";
import { nudgeSchema } from "./schema";
import { createStore } from "./store";
import type { NudgeOptions } from "./types";
import { VERSION } from "./version";

const RESERVED_EVENTS = new Set([...USER_EVENTS, ...ORGANIZATION_EVENTS]);
/**
 * The organization plugin's routes the plugin records, by path (or operation id for the server-only addMember), and
 * the event each records for the organization. "delete" removes the organization's activity rows instead.
 */
const ORGANIZATION_ROUTES: Record<string, string> = {
  "/organization/invite-member": "member.invited",
  "/organization/accept-invitation": "member.added",
  addOrganizationMember: "member.added",
  "/organization/remove-member": "member.removed",
  "/organization/leave": "member.removed",
  "/organization/delete": "delete",
};
const routeOf = (ctx: { path?: string; operationId?: unknown }) =>
  ORGANIZATION_ROUTES[ctx.path ?? (typeof ctx.operationId === "string" ? ctx.operationId : "")];
const MINUTE = 60;
/**
 * The default rate limits of the public routes, per IP (Better Auth applies them in production, or with
 * `rateLimit.enabled`). Override one with Better Auth's `rateLimit.customRules`, which wins over a plugin's rules:
 * `customRules: { "/nudge/track": { window: 60, max: 120 } }`.
 * `/nudge/unsubscribe*` gets a ceiling no one reaches, because without a rule Better Auth applies its global limit
 * (100 per 10 s): one-click POSTs (RFC 8058) come from a mail provider's shared IPs (or, without a client IP, share
 * one bucket for the whole app), a 429 there loses an unsubscribe the mail client already showed as done, and the
 * token is an HMAC, so throttling protects nothing.
 */
const NUDGE_RATE_LIMITS = [
  { pathMatcher: (path: string) => path === "/nudge/track", window: MINUTE, max: 60 },
  { pathMatcher: (path: string) => path.startsWith("/nudge/preferences"), window: MINUTE, max: 30 },
  { pathMatcher: (path: string) => path.startsWith("/nudge/unsubscribe"), window: MINUTE, max: 1_000_000 },
];
const logFailure = (what: string, err: unknown) => console.error(`[better-nudge] could not record ${what}`, err);

/**
 * The better-nudge Better Auth plugin: schema, activity endpoints and the login / email_verified hooks.
 * @param options - The nudge options; sequences are validated here and throw on the first problem.
 * @returns The plugin, with its options kept for the engine and endpoints.
 */
export function nudge(options: NudgeOptions) {
  if (options.secret !== undefined && (typeof options.secret !== "string" || options.secret.length < 32)) {
    throw new ValidationError(
      "nudge secret must be at least 32 characters (or leave it out to derive it from Better Auth's secret)",
    );
  }
  if (options.cronSecret !== undefined && (typeof options.cronSecret !== "string" || options.cronSecret.length < 16)) {
    throw new ValidationError("nudge cronSecret must be at least 16 characters");
  }
  for (const e of options.clientEvents ?? []) {
    if (!NAME_RE.test(e)) throw new ValidationError(`invalid event name: ${e}`);
    if (RESERVED_EVENTS.has(e)) throw new ValidationError(`clientEvents cannot contain reserved event ${e}`);
  }
  validateSequences(options.sequences);
  // Marketing email needs a lawful basis the plugin cannot know: the project states its rule once, explicitly.
  if (!options.canReceive && options.sequences.some((s) => s.steps.some((st) => st.category === "marketing")))
    throw new ValidationError(
      "marketing steps need canReceive: return true for the people who may receive marketing emails (their consent, or your soft opt-in rule), or pass canReceive: () => true to send to every verified address",
    );
  validateSendWindow(options);
  validateRetention(options);
  return {
    id: "nudge",
    version: VERSION,
    // mergeSchema writes into the object it gets: clone, so two instances never share renamed tables.
    schema: mergeSchema(structuredClone(nudgeSchema), options.schema),
    options,
    $ERROR_CODES: NUDGE_ERROR_CODES,
    rateLimit: NUDGE_RATE_LIMITS,
    hooks: {
      after: [
        {
          // Never matches without Better Auth's organization plugin: its routes are the only ones listed.
          matcher: (ctx) => routeOf(ctx) !== undefined,
          handler: createAuthMiddleware(async (ctx) => {
            // The handler's context has no operation id: a matched route without a listed path is addMember.
            const event = ORGANIZATION_ROUTES[ctx.path] ?? ORGANIZATION_ROUTES.addOrganizationMember;
            // Every route returns its member, invitation or organization, or `{ member }`; an error is an APIError.
            const out = ctx.context.returned as { organizationId?: unknown; id?: unknown; member?: unknown } | null;
            if (!out || typeof out !== "object" || out instanceof Error) return;
            const row = (out.member ?? out) as { organizationId?: unknown; id?: unknown };
            const organizationId = event === "delete" ? row.id : row.organizationId;
            if (typeof organizationId !== "string") return;
            try {
              const store = createStore(ctx.context.adapter);
              if (event === "delete") await store.deleteOrganizationActivity(organizationId);
              else await track(store, { organizationId }, event);
            } catch (err) {
              logFailure(event, err);
            }
          }),
        },
      ],
    },
    endpoints: {
      ...trackEndpoints(options),
      ...unsubscribeEndpoints(options),
      ...runEndpoints(options),
      ...adminEndpoints(options),
      ...preferencesEndpoints(options),
    },
    init(ctx) {
      // Never throw here: it would fail every Better Auth request, sign-in included. The plugin turns its own
      // features off instead, and the routes that need them answer NUDGE_DISABLED with the same sentence.
      const problem = configProblem(options, ctx);
      if (problem)
        console.error(
          `[better-nudge] disabled: ${problem}. Sign-in is unaffected; runs, previews and email links answer NUDGE_DISABLED until it is fixed.`,
        );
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
  } satisfies BetterAuthPlugin;
}

// Registers the plugin's type with Better Auth, so `ctx.context.getPlugin("nudge")` returns its exact type.
declare module "@better-auth/core" {
  interface BetterAuthPluginRegistry<AuthOptions, Options> {
    nudge: { creator: typeof nudge };
  }
}
