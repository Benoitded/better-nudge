import { createAuthEndpoint, getSessionFromCtx } from "better-auth/api";
import { createStore, type Store } from "../store";
import type { Mode, NudgeOptions, NudgeUser, Preferences, UserRecord } from "../types";
import { verifyUnsubscribe } from "../unsubscribe";
import { refuse, text } from "./shared";

/**
 * Everything kept about one user: the person, their activity, their sends (newest first) and their unsubscribes.
 * @param store - The store.
 * @param user - The user.
 * @param limit - At most this many sends (optional, default every one).
 * @returns The record.
 */
export async function userRecord(store: Store, user: NudgeUser, limit?: number): Promise<UserRecord> {
  const [activity, sends, unsubscribes] = await Promise.all([
    store.listUserActivity(user.id),
    store.listUserSends(user.id, limit),
    store.listUnsubscribes(user.id),
  ]);
  return {
    user: { id: user.id, email: user.email, name: user.name ?? null, createdAt: user.createdAt },
    activity,
    sends,
    unsubscribes,
  };
}

/**
 * The sequences a person may opt out of: at least one marketing step, and not off.
 * @param options - The nudge options.
 * @param modes - The admin's mode overrides, by sequence id.
 * @returns The sequences.
 */
export const listedSequences = (options: NudgeOptions, modes: Record<string, Mode>) =>
  options.sequences.filter(
    (s) => s.steps.some((st) => st.category === "marketing") && (modes[s.id] ?? s.mode) !== "off",
  );

/**
 * The read and update of a person's preferences, authorized by their session or by the token of an email link, and
 * the server-only export and suppression.
 * @param options - The nudge options.
 * @returns The endpoints, keyed as they appear on `auth.api`.
 */
export function preferencesEndpoints(options: NudgeOptions) {
  const listed = (modes: Record<string, Mode>) => listedSequences(options, modes);

  async function preferencesOf(store: Store, userId: string, canResubscribe: boolean): Promise<Preferences> {
    const [modes, rows] = await Promise.all([store.getModes(), store.listUnsubscribes(userId)]);
    const scopes = new Set(rows.map((r) => r.scope));
    return {
      all: !scopes.has("all"),
      suppressed: scopes.has("suppressed"),
      canResubscribe,
      sequences: listed(modes).map((s) => ({
        id: s.id,
        label: s.label ?? s.id,
        ...(s.description === undefined ? {} : { description: s.description }),
        subscribed: !scopes.has(s.id),
      })),
    };
  }

  /**
   * The user a preferences request acts for. A `?t=` token wins over any session and is enough alone: the link of an
   * email must work signed out, and a token's scope does not limit it (it is the person's own link).
   * @returns The user id, and whether the request came with a session (only a session may resubscribe).
   */
  async function whoIs(
    ctx: Parameters<typeof getSessionFromCtx>[0] & { query?: unknown },
  ): Promise<{ userId: string; signedIn: boolean }> {
    const t = (ctx.query as { t?: unknown } | undefined)?.t;
    if (t !== undefined) {
      const token = await verifyUnsubscribe(options.secret, String(t));
      if (!token) throw refuse("UNAUTHORIZED", "invalid link");
      return { userId: token.userId, signedIn: false };
    }
    const session = await getSessionFromCtx(ctx);
    if (!session) throw refuse("UNAUTHORIZED", "unauthorized");
    return { userId: session.user.id, signedIn: true };
  }

  const userOf = async (store: Store, id: string) => {
    const user = await store.getUser(id);
    if (!user) throw refuse("NOT_FOUND", "user not found");
    return user;
  };

  return {
    nudgePreferences: createAuthEndpoint(
      "/nudge/preferences",
      { method: "GET", metadata: { $Infer: { query: {} as { t?: string } } } },
      async (ctx) => {
        const store = createStore(ctx.context.adapter);
        const who = await whoIs(ctx);
        const user = await userOf(store, who.userId);
        return preferencesOf(store, user.id, who.signedIn);
      },
    ),

    nudgeUpdatePreferences: createAuthEndpoint(
      "/nudge/preferences/update",
      {
        method: "POST",
        metadata: { $Infer: { body: {} as { scope: string; subscribed: boolean }, query: {} as { t?: string } } },
      },
      async (ctx) => {
        const store = createStore(ctx.context.adapter);
        const who = await whoIs(ctx);
        const user = await userOf(store, who.userId);
        // A bounce or a complaint is not the person's to undo: nothing changes, in either direction, whatever the body.
        if ((await store.listUnsubscribes(user.id)).some((r) => r.scope === "suppressed"))
          throw refuse("FORBIDDEN", "this address is suppressed");
        const body = (ctx.body ?? {}) as Record<string, unknown>;
        if (typeof body.subscribed !== "boolean") throw refuse("BAD_REQUEST", "subscribed must be a boolean");
        const scope = body.scope;
        if (scope !== "all" && !listed(await store.getModes()).some((s) => s.id === scope))
          throw refuse("BAD_REQUEST", "unknown scope");
        // Tokens never expire and travel with forwarded emails: they may opt out, never back in (consent).
        if (body.subscribed && !who.signedIn) throw refuse("FORBIDDEN", "sign in to resubscribe");
        if (body.subscribed) await store.resubscribe(user.id, scope as string);
        else await store.unsubscribe(user.id, scope as string, "user");
        return preferencesOf(store, user.id, who.signedIn);
      },
    ),

    // Server only: these two are on auth.api, never on the HTTP router.
    nudgeExportUser: createAuthEndpoint.serverOnly(
      { method: "POST", metadata: { $Infer: { body: {} as { userId: string } } } },
      async (ctx) => {
        const store = createStore(ctx.context.adapter);
        const body = (ctx.body ?? {}) as Record<string, unknown>;
        return userRecord(store, await userOf(store, text(body.userId, "userId")));
      },
    ),

    nudgeSuppress: createAuthEndpoint.serverOnly(
      { method: "POST", metadata: { $Infer: { body: {} as { email: string; reason: string } } } },
      async (ctx) => {
        const store = createStore(ctx.context.adapter);
        const body = (ctx.body ?? {}) as Record<string, unknown>;
        const email = text(body.email, "email");
        const reason = text(body.reason, "reason");
        const user = await store.findUserByEmail(email);
        if (!user) return { suppressed: false };
        await store.unsubscribe(user.id, "suppressed", reason);
        return { suppressed: true };
      },
    ),
  };
}
