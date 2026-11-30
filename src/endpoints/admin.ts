import { createAuthEndpoint, createAuthMiddleware, sessionMiddleware } from "better-auth/api";
import type { DBAdapter } from "better-auth/types";
import { planNudges } from "../engine/run";
import { renderTemplate, withTimeout } from "../render";
import { createStore, type Store, stuckBefore } from "../store";
import type { Mode, NudgeOptions, NudgeOrganization, NudgeUser, SendStatus } from "../types";
import { signUnsubscribe, unsubscribeUrl } from "../unsubscribe";
import { userRecord } from "./preferences";
import { refuse, resolveRequest, text } from "./shared";

const MODES: Mode[] = ["off", "dry_run", "live"];
const STATUSES: SendStatus[] = ["claimed", "sent", "failed", "dry_run"];
const DAY_MS = 86_400_000;
const ADMIN_SENDS = 100;
/** What an organization sequence's preview and test send render with: they are not about a real organization. */
const SAMPLE_ORGANIZATION: NudgeOrganization = {
  id: "sample",
  name: "Sample organization",
  slug: "sample",
  createdAt: new Date(0),
};

/**
 * Adds the organization's name to the send rows of organization sequences (null once it is gone). Reads the
 * organization table only when a row has an organization, so it works without the organization plugin.
 * @param store - The store.
 * @param rows - The send rows.
 * @returns The rows, each with `organizationName`.
 */
async function withOrganizationNames<R extends { organizationId?: string | null }>(store: Store, rows: R[]) {
  const ids = rows.flatMap((r) => (r.organizationId ? [r.organizationId] : []));
  const orgs = ids.length ? await store.getOrganizations(ids) : new Map<string, NudgeOrganization>();
  return rows.map((r) => ({ ...r, organizationName: (r.organizationId && orgs.get(r.organizationId)?.name) || null }));
}

const int = (v: unknown, fallback: number, min: number, max: number) => {
  const n = Number.parseInt(String(v ?? ""), 10);
  return Number.isNaN(n) ? fallback : Math.min(max, Math.max(min, n));
};

/**
 * The admin endpoints: every one needs a session whose user passes `isAdmin`.
 * @param options - The nudge options.
 * @returns The endpoints, keyed as they appear on `auth.api`.
 */
export function adminEndpoints(options: NudgeOptions) {
  const isAdmin =
    options.isAdmin ??
    ((u: NudgeUser) =>
      (u.role ?? "")
        .split(",")
        .map((r) => r.trim())
        .includes("admin"));
  // Sends rows only need the timeout, not appUrl: a missing baseURL must not break the list.
  const stuckSince = () => stuckBefore(new Date(), options.sendTimeoutMs ?? 30000);
  const markStuck = <R extends { status: SendStatus; createdAt: Date }>(rows: R[]) => {
    const before = stuckSince();
    return rows.map((r) => ({ ...r, stuck: r.status === "claimed" && new Date(r.createdAt) < before }));
  };
  // Written once: 401 comes from sessionMiddleware, 403 from here.
  const adminOnly = createAuthMiddleware({ use: [sessionMiddleware] }, async (ctx) => {
    if (!isAdmin(ctx.context.session.user as unknown as NudgeUser)) throw refuse("FORBIDDEN");
  });
  const guard = { use: [sessionMiddleware, adminOnly] };
  const previewBody = {} as { sequence: string; step: string; userId?: string };

  /**
   * Renders one step for a user (the admin by default): the shared part of preview and test-send.
   * @param ctx - The endpoint context.
   * @param forTest - True for a test send: the unsubscribe link is signed for the admin who receives it, never for
   * the user whose data fills the template (default: false, optional).
   */
  async function build(
    ctx: Parameters<typeof resolveRequest>[1] & {
      body?: unknown;
      context: { adapter: DBAdapter; session: { user: unknown } };
    },
    forTest = false,
  ) {
    const body = (ctx.body ?? {}) as Record<string, unknown>;
    const seq = options.sequences.find((s) => s.id === body.sequence);
    const step = seq?.steps.find((s) => s.id === body.step);
    if (!seq || !step) throw refuse("UNKNOWN_STEP");
    const admin = ctx.context.session.user as unknown as NudgeUser;
    const store = createStore(ctx.context.adapter);
    let user = admin;
    let data: Record<string, unknown> = step.preview ?? {};
    if (body.userId !== undefined) {
      const found = await store.getUser(text(body.userId, "userId"));
      if (!found) throw refuse("USER_NOT_FOUND");
      user = found;
      if (seq.start && seq.scope === "user") {
        const last = (await store.getActivity(user.id, seq.start.event))?.lastData;
        if (last) data = last as Record<string, unknown>;
      }
    }
    const opts = await resolveRequest(options, ctx);
    const unsubscribe =
      step.category === "marketing"
        ? unsubscribeUrl(
            opts.appUrl,
            opts.basePath,
            await signUnsubscribe(opts.secret, forTest ? admin.id : user.id, seq.id),
          )
        : undefined;
    try {
      const controller = new AbortController();
      const rendering = renderTemplate(
        step,
        {
          user,
          ...(seq.scope === "organization" ? { organization: SAMPLE_ORGANIZATION } : {}),
          data,
          sequence: seq.id,
          step: step.id,
          anchor: new Date(),
          locale: options.locale?.(user),
          unsubscribeUrl: unsubscribe,
          appUrl: opts.appUrl,
          signal: controller.signal,
        },
        options.render,
      );
      const email = await withTimeout(rendering, opts.callbackTimeoutMs, "template timed out", controller);
      return { email, admin, opts };
    } catch (err) {
      throw refuse("TEMPLATE_FAILED", err instanceof Error ? err.message : String(err));
    }
  }

  return {
    nudgeAdminSequences: createAuthEndpoint("/nudge/admin/sequences", { method: "GET", ...guard }, async (ctx) => {
      const store = createStore(ctx.context.adapter);
      const modes = await store.getModes();
      const now = Date.now();
      const since = (days: number) => new Date(now - days * DAY_MS);
      const sequences = await Promise.all(
        options.sequences.map(async (s) => {
          const [sent7d, sent30d, dryRun7d, failed7d] = await Promise.all([
            store.countSends(s.id, "sent", since(7)),
            store.countSends(s.id, "sent", since(30)),
            store.countSends(s.id, "dry_run", since(7)),
            store.countSends(s.id, "failed", since(7)),
          ]);
          return {
            id: s.id,
            label: s.label ?? s.id,
            ...(s.description === undefined ? {} : { description: s.description }),
            mode: modes[s.id] ?? s.mode,
            source: s.id in modes ? ("admin" as const) : ("config" as const),
            steps: s.steps.map((st) => ({ id: st.id, after: st.after, category: st.category })),
            counts: { sent7d, sent30d, dryRun7d, failed7d },
          };
        }),
      );
      return { sequences };
    }),

    nudgeAdminSetMode: createAuthEndpoint(
      "/nudge/admin/mode",
      { method: "POST", ...guard, metadata: { $Infer: { body: {} as { sequence: string; mode: Mode } } } },
      async (ctx) => {
        const body = (ctx.body ?? {}) as Record<string, unknown>;
        if (!MODES.includes(body.mode as Mode)) throw refuse("INVALID_INPUT", "mode must be off, dry_run or live");
        if (!options.sequences.some((s) => s.id === body.sequence)) throw refuse("UNKNOWN_SEQUENCE");
        await createStore(ctx.context.adapter).setMode(
          body.sequence as string,
          body.mode as Mode,
          ctx.context.session.user.id,
        );
        return { ok: true as const };
      },
    ),

    nudgeAdminPlan: createAuthEndpoint("/nudge/admin/plan", { method: "GET", ...guard }, async (ctx) =>
      planNudges(createStore(ctx.context.adapter), await resolveRequest(options, ctx)),
    ),

    nudgeAdminSends: createAuthEndpoint(
      "/nudge/admin/sends",
      {
        method: "GET",
        ...guard,
        metadata: {
          $Infer: { query: {} as { sequence?: string; status?: string; to?: string; offset?: string; limit?: string } },
        },
      },
      async (ctx) => {
        const q = (ctx.query ?? {}) as Record<string, string | undefined>;
        if (q.status && !STATUSES.includes(q.status as SendStatus)) throw refuse("INVALID_INPUT", "invalid status");
        const store = createStore(ctx.context.adapter);
        const { rows, total } = await store.listSends({
          sequence: q.sequence || undefined,
          status: (q.status || undefined) as SendStatus | undefined,
          to: q.to || undefined,
          offset: int(q.offset, 0, 0, Number.MAX_SAFE_INTEGER),
          limit: int(q.limit, 50, 1, 200),
        });
        return { rows: markStuck(await withOrganizationNames(store, rows)), total };
      },
    ),

    nudgeAdminUser: createAuthEndpoint(
      "/nudge/admin/user",
      { method: "GET", ...guard, metadata: { $Infer: { query: {} as { email?: string; userId?: string } } } },
      async (ctx) => {
        const q = (ctx.query ?? {}) as Record<string, string | undefined>;
        if (!q.email && !q.userId) throw refuse("INVALID_INPUT", "email or userId is required");
        const store = createStore(ctx.context.adapter);
        const user = q.userId ? await store.getUser(q.userId) : await store.findUserByEmail(q.email as string);
        if (!user) throw refuse("USER_NOT_FOUND");
        const record = await userRecord(store, user, ADMIN_SENDS);
        return { ...record, sends: markStuck(await withOrganizationNames(store, record.sends)) };
      },
    ),

    nudgeAdminUnsubscribe: createAuthEndpoint(
      "/nudge/admin/unsubscribe",
      {
        method: "POST",
        ...guard,
        metadata: {
          $Infer: { body: {} as { userId: string; scope: string; subscribed: boolean; reason?: string } },
        },
      },
      async (ctx) => {
        const body = (ctx.body ?? {}) as Record<string, unknown>;
        const userId = text(body.userId, "userId");
        // The admin may also act on transactional or off sequences, and set or lift "suppressed".
        const scope = body.scope;
        if (scope !== "all" && scope !== "suppressed" && !options.sequences.some((s) => s.id === scope))
          throw refuse("UNKNOWN_SCOPE");
        if (typeof body.subscribed !== "boolean") throw refuse("INVALID_INPUT", "subscribed must be a boolean");
        if (body.reason !== undefined && typeof body.reason !== "string")
          throw refuse("INVALID_INPUT", "reason must be a string");
        const store = createStore(ctx.context.adapter);
        if (!(await store.getUser(userId))) throw refuse("USER_NOT_FOUND");
        if (body.subscribed) await store.resubscribe(userId, scope as string);
        else await store.unsubscribe(userId, scope as string, (body.reason as string | undefined) || "admin");
        return { ok: true as const };
      },
    ),

    nudgeAdminPreview: createAuthEndpoint(
      "/nudge/admin/preview",
      { method: "POST", ...guard, metadata: { $Infer: { body: previewBody } } },
      async (ctx) => (await build(ctx)).email,
    ),

    nudgeAdminTestSend: createAuthEndpoint(
      "/nudge/admin/test-send",
      { method: "POST", ...guard, metadata: { $Infer: { body: previewBody } } },
      async (ctx) => {
        const { email, admin, opts } = await build(ctx, true);
        try {
          const sending = new AbortController();
          const result = await withTimeout(
            opts.send(
              {
                from: opts.from,
                to: admin.email,
                subject: `[test] ${email.subject}`,
                html: email.html,
                text: email.text,
                replyTo: email.replyTo,
                tags: email.tags,
                headers: {},
                idempotencyKey: `test:${crypto.randomUUID()}`,
              },
              { signal: sending.signal },
            ),
            opts.sendTimeoutMs,
            "send timed out",
            sending,
          );
          return { ok: true as const, id: result?.id };
        } catch (err) {
          throw refuse("SEND_FAILED", err instanceof Error ? err.message : String(err));
        }
      },
    ),
  };
}
