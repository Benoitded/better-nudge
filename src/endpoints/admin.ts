import { createAuthEndpoint, createAuthMiddleware, sessionMiddleware } from "better-auth/api";
import type { DBAdapter } from "better-auth/types";
import { planNudges } from "../engine/run";
import { renderTemplate, withTimeout } from "../render";
import { createStore } from "../store";
import type { Mode, NudgeOptions, NudgeUser, SendStatus } from "../types";
import { signUnsubscribe, unsubscribeUrl } from "../unsubscribe";
import { refuse, resolveRequest } from "./shared";

const MODES: Mode[] = ["off", "dry_run", "live"];
const STATUSES: SendStatus[] = ["claimed", "sent", "failed", "dry_run"];
const DAY_MS = 86_400_000;

const text = (v: unknown, name: string) => {
  if (typeof v !== "string" || !v) throw refuse("BAD_REQUEST", `${name} is required`);
  return v;
};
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
  const isAdmin = options.isAdmin ?? ((u: NudgeUser) => (u.role ?? "").split(",").includes("admin"));
  // Written once: 401 comes from sessionMiddleware, 403 from here.
  const adminOnly = createAuthMiddleware({ use: [sessionMiddleware] }, async (ctx) => {
    if (!isAdmin(ctx.context.session.user as unknown as NudgeUser)) throw refuse("FORBIDDEN", "forbidden");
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
    if (!seq || !step) throw refuse("NOT_FOUND", "unknown sequence or step");
    const admin = ctx.context.session.user as unknown as NudgeUser;
    const store = createStore(ctx.context.adapter);
    let user = admin;
    let data: Record<string, unknown> = step.preview ?? {};
    if (body.userId !== undefined) {
      const found = await store.getUser(text(body.userId, "userId"));
      if (!found) throw refuse("NOT_FOUND", "user not found");
      user = found;
      if (seq.start) {
        const last = (await store.getActivity(user.id, seq.start.event))?.lastData;
        if (last) data = last as Record<string, unknown>;
      }
    }
    const opts = resolveRequest(options, ctx);
    const unsubscribe =
      step.category === "marketing"
        ? unsubscribeUrl(
            opts.appUrl,
            opts.basePath,
            await signUnsubscribe(options.secret, forTest ? admin.id : user.id, seq.id),
          )
        : undefined;
    try {
      const controller = new AbortController();
      const rendering = renderTemplate(
        step,
        {
          user,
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
      throw refuse("UNPROCESSABLE_ENTITY", err instanceof Error ? err.message : String(err));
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
        if (!MODES.includes(body.mode as Mode)) throw refuse("BAD_REQUEST", "mode must be off, dry_run or live");
        if (!options.sequences.some((s) => s.id === body.sequence)) throw refuse("NOT_FOUND", "unknown sequence");
        await createStore(ctx.context.adapter).setMode(
          body.sequence as string,
          body.mode as Mode,
          ctx.context.session.user.id,
        );
        return { ok: true as const };
      },
    ),

    nudgeAdminPlan: createAuthEndpoint("/nudge/admin/plan", { method: "GET", ...guard }, async (ctx) =>
      planNudges(createStore(ctx.context.adapter), resolveRequest(options, ctx)),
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
        if (q.status && !STATUSES.includes(q.status as SendStatus)) throw refuse("BAD_REQUEST", "invalid status");
        return createStore(ctx.context.adapter).listSends({
          sequence: q.sequence || undefined,
          status: (q.status || undefined) as SendStatus | undefined,
          to: q.to || undefined,
          offset: int(q.offset, 0, 0, Number.MAX_SAFE_INTEGER),
          limit: int(q.limit, 50, 1, 200),
        });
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
          throw refuse("BAD_GATEWAY", err instanceof Error ? err.message : String(err));
        }
      },
    ),
  };
}
