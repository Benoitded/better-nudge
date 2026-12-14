import { createAuthEndpoint, createAuthMiddleware, sensitiveSessionMiddleware } from "better-auth/api";
import type { DBAdapter } from "better-auth/types";
import { planNudges } from "../engine/run";
import { type MarkedEmail, type MarkInput, mapMarkers, markedHtml, withMarkers } from "../marks";
import { renderTemplate, withTimeout } from "../render";
import { createStore, type Store, stuckBefore } from "../store";
import type {
  Mode,
  NudgeOptions,
  NudgeOrganization,
  NudgeUser,
  SendStatus,
  SequenceDef,
  StepPreview,
  TemplateContext,
} from "../types";
import { signUnsubscribe, unsubscribeUrl } from "../unsubscribe";
import { userRecord } from "./preferences";
import { refuse, resolveRequest, text } from "./shared";

const MODES: Mode[] = ["off", "dry_run", "live"];
const STATUSES: SendStatus[] = ["claimed", "sent", "failed", "dry_run"];
const DAY_MS = 86_400_000;
const ADMIN_SENDS = 100;
const DAYS = 30;
// The last 30 days of a sequence are read at most this many rows (newest first), over all 30 days, not per day. Below
// the cap the counts come from these rows; at the cap the older days are marked not counted and the totals are counted.
const ROWS_CAP = 10_000;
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

/** One UTC day of a sequence's sends. */
export interface DayCounts {
  /** "YYYY-MM-DD", UTC. */
  date: string;
  /** False for a day the capped read may have cut: its counts are 0, not shown. */
  counted: boolean;
  sent: number;
  dryRun: number;
  failed: number;
}

/**
 * Counts a sequence's rows per UTC day over the last 30 days, today included. When the cap was reached, the day of
 * the oldest row read may be partial: it and the days before it are marked not counted, never shown short.
 * @param rows - The rows, newest first (`recentSends`).
 * @param start - Midnight UTC of the first day.
 * @param capped - True when the read hit the cap.
 * @returns The 30 days, oldest first.
 */
export function dailyCounts(rows: { createdAt: Date | string; status: SendStatus }[], start: number, capped: boolean) {
  const days: DayCounts[] = Array.from({ length: DAYS }, (_, i) => ({
    date: new Date(start + i * DAY_MS).toISOString().slice(0, 10),
    counted: true,
    sent: 0,
    dryRun: 0,
    failed: 0,
  }));
  let oldest = DAYS;
  for (const r of rows) {
    const i = Math.floor((new Date(r.createdAt).getTime() - start) / DAY_MS);
    if (i < 0 || i >= DAYS) continue;
    oldest = Math.min(oldest, i);
    const key =
      r.status === "sent" ? "sent" : r.status === "dry_run" ? "dryRun" : r.status === "failed" ? "failed" : null;
    if (key) days[i][key] += 1;
  }
  if (!capped) return days;
  return days.map((d, i) => (i > oldest ? d : { ...d, counted: false, sent: 0, dryRun: 0, failed: 0 }));
}

/**
 * Counts rows by status: the 30 day counts of a sequence, or of one step, read from the rows already loaded.
 * @param rows - The rows.
 * @returns `sent30d`, `dryRun30d` and `failed30d`.
 */
const countRows = (rows: { status: SendStatus }[]) => ({
  sent30d: rows.filter((r) => r.status === "sent").length,
  dryRun30d: rows.filter((r) => r.status === "dry_run").length,
  failed30d: rows.filter((r) => r.status === "failed").length,
});

/**
 * What the admin shows of a sequence's start and stop conditions: triggers by event, functions as "custom".
 * @param s - The sequence.
 * @returns `start` (null when it reads candidates()), `stopWhen`, `stillEligible` and the `recipients` roles.
 */
const rules = (s: SequenceDef) => ({
  scope: s.scope,
  start: s.start ? { kind: s.start.kind, event: s.start.event } : null,
  stopWhen: s.stopWhen.map((w) =>
    typeof w === "function" ? { kind: "custom" as const } : { kind: w.kind, event: w.event },
  ),
  stillEligible: Boolean(s.stillEligible),
  ...(s.scope === "organization"
    ? { recipients: typeof s.recipients === "function" ? ("custom" as const) : (s.recipients ?? ["owner"]) }
    : {}),
});

/** The sample values of a preview: the step's own `preview`, then what the admin typed. */
interface Sample {
  name?: string | undefined;
  user?: Record<string, unknown> | undefined;
  data?: Record<string, unknown> | undefined;
  organization?: { name?: string | undefined; slug?: string | undefined } | undefined;
}

/**
 * Checks the `sample` of a preview or test send.
 * @param v - The body's `sample`.
 * @returns The sample values, or undefined.
 * @throws INVALID_INPUT when a field has the wrong type.
 */
function readSample(v: unknown): Sample | undefined {
  if (v === undefined || v === null) return undefined;
  const isObject = (x: unknown): x is Record<string, unknown> =>
    typeof x === "object" && x !== null && !Array.isArray(x);
  if (!isObject(v)) throw refuse("INVALID_INPUT", "sample must be an object");
  // An empty string is a name (the template's fallback shows); to use the step's own, leave the field out.
  if (v.name !== undefined && typeof v.name !== "string") throw refuse("INVALID_INPUT", "sample.name must be a string");
  if (v.data !== undefined && !isObject(v.data)) throw refuse("INVALID_INPUT", "sample.data must be an object");
  if (v.user !== undefined && !isObject(v.user)) throw refuse("INVALID_INPUT", "sample.user must be an object");
  const org = v.organization;
  if (
    org !== undefined &&
    (!isObject(org) || [org.name, org.slug].some((x) => x !== undefined && typeof x !== "string"))
  )
    throw refuse("INVALID_INPUT", "sample.organization must be { name?, slug? } strings");
  return v as Sample;
}

/**
 * Points the html's inline images (`cid:logo`, in an attribute or a CSS `url()`) at the `previewAssets` URLs.
 * @param html - The rendered html.
 * @param assets - The `previewAssets` option (optional).
 * @returns The html, unchanged without the option or for an id it does not know.
 */
export function withPreviewAssets(html: string, assets: NudgeOptions["previewAssets"]): string {
  if (!assets) return html;
  const find =
    typeof assets === "function" ? assets : (id: string) => (Object.hasOwn(assets, id) ? assets[id] : undefined);
  return html.replace(/(["'(])cid:([^"'()\s]+)/g, (whole, open: string, id: string) => {
    const url = find(id);
    // Percent-encoded, the characters that could end the attribute, the url() or the tag stay inside them.
    return url
      ? open + url.replace(/["'()<>\s]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")}`)
      : whole;
  });
}

const int = (v: unknown, fallback: number, min: number, max: number) => {
  const n = Number.parseInt(String(v ?? ""), 10);
  return Number.isNaN(n) ? fallback : Math.min(max, Math.max(min, n));
};

/**
 * Better Auth's admin plugin rule, used when no `isAdmin` is given: one of its `adminRoles` (default `["admin"]`)
 * among the comma-separated `user.role`, or the user in its `adminUserIds`.
 * @param u - The signed-in user.
 * @param plugins - Better Auth's plugins, where the admin plugin's options are read (optional).
 * @returns Whether the user is an admin.
 */
export function isAdminByDefault(u: NudgeUser, plugins?: ReadonlyArray<{ id: string; options?: unknown }>): boolean {
  const opts = (plugins?.find((p) => p.id === "admin")?.options ?? {}) as {
    adminRoles?: string | string[];
    adminUserIds?: string[];
  };
  const adminRoles = (Array.isArray(opts.adminRoles) ? opts.adminRoles : (opts.adminRoles ?? "admin").split(",")).map(
    (r) => r.trim(),
  );
  const roles = (u.role ?? "").split(",").map((r) => r.trim());
  return roles.some((r) => adminRoles.includes(r)) || !!opts.adminUserIds?.includes(u.id);
}

/**
 * The admin endpoints: every one needs a session whose user passes `isAdmin`.
 * @param options - The nudge options.
 * @returns The endpoints, keyed as they appear on `auth.api`.
 */
export function adminEndpoints(options: NudgeOptions) {
  // Sends rows only need the timeout, not appUrl: a missing baseURL must not break the list.
  const stuckSince = () => stuckBefore(new Date(), options.sendTimeoutMs ?? 30000);
  const markStuck = <R extends { status: SendStatus; createdAt: Date }>(rows: R[]) => {
    const before = stuckSince();
    return rows.map((r) => ({ ...r, stuck: r.status === "claimed" && new Date(r.createdAt) < before }));
  };
  // Written once: 401 comes from sensitiveSessionMiddleware, 403 from here. The sensitive variant reads the session
  // from the database, never the cookie cache, so a demoted admin loses access at once, as in Better Auth's admin plugin.
  const adminOnly = createAuthMiddleware({ use: [sensitiveSessionMiddleware] }, async (ctx) => {
    const user = ctx.context.session.user as unknown as NudgeUser;
    const allowed = options.isAdmin ? options.isAdmin(user) : isAdminByDefault(user, ctx.context.options.plugins);
    if (!allowed) throw refuse("FORBIDDEN");
  });
  // The session middleware first as well: it types `ctx.context.session` for the handlers.
  const guard = { use: [sensitiveSessionMiddleware, adminOnly] };
  const previewBody = {} as {
    sequence: string;
    step: string;
    /** A real person whose data fills the template; without it, the sample values. */
    userId?: string;
    /** Overrides the step's `preview` values (ignored with userId). */
    sample?: {
      name?: string;
      /** Other fields of the recipient (`id` and `email` stay the admin's). */
      user?: Record<string, unknown>;
      data?: Record<string, unknown>;
      organization?: { name?: string; slug?: string };
    };
    /** The locale the template receives (default: the sample's, or the `locale` option for the person). */
    locale?: string;
    /** Also answer `marked`: where each value went (preview only). */
    marks?: boolean;
  };

  /**
   * Renders one step for a real user or with sample values: the shared part of preview and test-send. With `marks`,
   * renders it a second time with a marker in place of each string value, to tell where each one went.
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
    if (body.locale !== undefined && typeof body.locale !== "string")
      throw refuse("INVALID_INPUT", "locale must be a string");
    if (body.marks !== undefined && typeof body.marks !== "boolean")
      throw refuse("INVALID_INPUT", "marks must be a boolean");
    const sample = readSample(body.sample);
    const defaults: StepPreview = step.preview ?? {};
    const admin = ctx.context.session.user as unknown as NudgeUser;
    const store = createStore(ctx.context.adapter);
    const name = sample?.name ?? defaults.name;
    // The sample fields never change who the email is for: a test still goes to the admin, its link signed for them.
    let user: NudgeUser = {
      ...admin,
      ...defaults.user,
      ...sample?.user,
      id: admin.id,
      email: admin.email,
      ...(name === undefined ? {} : { name }),
    };
    let data: Record<string, unknown> = sample?.data ?? defaults.data ?? {};
    let locale = (body.locale as string | undefined) || defaults.locale || options.locale?.(user);
    if (body.userId !== undefined) {
      const found = await store.getUser(text(body.userId, "userId"));
      if (!found) throw refuse("USER_NOT_FOUND");
      user = found;
      // Only the person's own data, none of the step's samples: an empty field shows the template's fallback.
      data = {};
      locale = (body.locale as string | undefined) || options.locale?.(user);
      if (seq.start && seq.scope === "user") {
        const last = (await store.getActivity(user.id, seq.start.event))?.lastData;
        if (last) data = last as Record<string, unknown>;
      }
    }
    const organization =
      seq.scope === "organization"
        ? {
            ...SAMPLE_ORGANIZATION,
            ...(defaults.organization?.name ? { name: defaults.organization.name } : {}),
            ...(defaults.organization?.slug ? { slug: defaults.organization.slug } : {}),
            ...(sample?.organization?.name !== undefined ? { name: sample.organization.name } : {}),
            ...(sample?.organization?.slug !== undefined ? { slug: sample.organization.slug } : {}),
          }
        : undefined;
    const opts = await resolveRequest(options, ctx);
    const unsubscribe =
      step.category === "marketing"
        ? unsubscribeUrl(
            opts.appUrl,
            opts.basePath,
            await signUnsubscribe(opts.secret, forTest ? admin.id : user.id, seq.id),
          )
        : undefined;
    const anchor = new Date();
    const render = async (
      input: Pick<TemplateContext, "user" | "organization" | "data" | "unsubscribeUrl" | "appUrl">,
    ) => {
      const controller = new AbortController();
      const rendering = renderTemplate(
        step,
        {
          ...input,
          sequence: seq.id,
          step: step.id,
          anchor,
          locale,
          signal: controller.signal,
        },
        options.render,
      );
      return withTimeout(rendering, opts.callbackTimeoutMs, "template timed out", controller);
    };
    let email: Awaited<ReturnType<typeof render>>;
    try {
      email = await render({ user, organization, data, unsubscribeUrl: unsubscribe, appUrl: opts.appUrl });
    } catch (err) {
      throw refuse("TEMPLATE_FAILED", err instanceof Error ? err.message : String(err));
    }
    let marked: MarkedEmail | undefined;
    if (body.marks && !forTest) {
      // Its own try: a template may throw on a marker where it takes a value apart (new URL, new Date, split()[1]).
      // The preview still shows, unmapped.
      try {
        const inputs: MarkInput[] = [];
        const nonce = Math.random()
          .toString(36)
          .slice(2, 8)
          .replace(/[^a-z0-9]/g, "a");
        const mark = <T>(v: T, path: string) => withMarkers(v, path, inputs, nonce) as T;
        // Every string field of the user but its id, which no one reads in an email and may feed a hash or a lookup.
        const markedUser = Object.fromEntries(
          Object.entries(user).map(([k, v]) => [k, k === "id" ? v : mark(v, `user.${k}`)]),
        ) as NudgeUser;
        const other = await render({
          user: markedUser,
          organization: organization && {
            ...organization,
            name: mark(organization.name, "organization.name"),
            slug: mark(organization.slug, "organization.slug"),
          },
          data: mark(data, "data"),
          unsubscribeUrl: mark(unsubscribe, "unsubscribeUrl"),
          appUrl: mark(opts.appUrl, "appUrl"),
        });
        const html = email.html && other.html ? mapMarkers(other.html, email.html, inputs) : null;
        marked = {
          subject: mapMarkers(other.subject, email.subject, inputs),
          html: html && markedHtml(html),
          text: email.text && other.text ? mapMarkers(other.text, email.text, inputs) : null,
        };
      } catch {
        marked = { subject: null, html: null, text: null };
      }
    }
    return { email, marked, admin, user, opts };
  }

  return {
    nudgeAdminSequences: createAuthEndpoint("/nudge/admin/sequences", { method: "GET", ...guard }, async (ctx) => {
      const store = createStore(ctx.context.adapter);
      const modes = await store.getModes();
      const now = Date.now();
      // The 30 days are UTC days, today included, so the daily bars add up to the 30 day counts.
      const start = Math.floor(now / DAY_MS) * DAY_MS - (DAYS - 1) * DAY_MS;
      const since30 = new Date(start);
      const sequences = await Promise.all(
        options.sequences.map(async (s) => {
          // One read per sequence; the counts come from its rows unless it hit the cap, then from count() queries.
          const recent = await store.recentSends(s.id, since30, ROWS_CAP);
          const capped = recent.length === ROWS_CAP;
          const counted = (step?: string) =>
            capped
              ? Promise.all(
                  (["sent", "dry_run", "failed"] as const).map((status) =>
                    store.countSends(s.id, status, since30, step),
                  ),
                ).then(([sent30d, dryRun30d, failed30d]) => ({ sent30d, dryRun30d, failed30d }))
              : countRows(step === undefined ? recent : recent.filter((r) => r.step === step));
          const [counts, steps] = await Promise.all([
            counted(),
            Promise.all(
              s.steps.map(async (st) => ({
                id: st.id,
                after: st.after,
                category: st.category,
                preview: st.preview ?? {},
                counts: await counted(st.id),
              })),
            ),
          ]);
          return {
            id: s.id,
            label: s.label ?? s.id,
            ...(s.description === undefined ? {} : { description: s.description }),
            mode: modes[s.id] ?? s.mode,
            source: s.id in modes ? ("admin" as const) : ("config" as const),
            ...rules(s),
            steps,
            counts,
            daily: dailyCounts(recent, start, capped),
          };
        }),
      );
      const scopes = ["all", ...options.sequences.map((s) => s.id)];
      return {
        sequences,
        unsubscribes30d: await store.countUnsubscribesSince(since30, scopes),
        sendToUnverified: Boolean(options.sendToUnverified),
        from: options.from,
      };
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
          $Infer: {
            query: {} as {
              sequence?: string;
              status?: string;
              to?: string;
              offset?: string;
              limit?: string;
              /** "0" leaves out `statusCounts`: a page change, whose counts the caller already holds. */
              counts?: string;
            },
          },
        },
      },
      async (ctx) => {
        const q = (ctx.query ?? {}) as Record<string, string | undefined>;
        if (q.status && q.status !== "stuck" && !STATUSES.includes(q.status as SendStatus))
          throw refuse("INVALID_INPUT", "invalid status");
        const store = createStore(ctx.context.adapter);
        const before = stuckSince();
        const base = { sequence: q.sequence || undefined, to: q.to || undefined };
        const stuck = q.status === "stuck";
        const withCounts = q.counts !== "0";
        const [{ rows, total }, counts, stuckCount] = await Promise.all([
          store.listSends({
            ...base,
            status: stuck ? "claimed" : ((q.status || undefined) as SendStatus | undefined),
            before: stuck ? before : undefined,
            offset: int(q.offset, 0, 0, Number.MAX_SAFE_INTEGER),
            limit: int(q.limit, 50, 1, 200),
          }),
          withCounts ? store.countSendsByStatus(base) : null,
          withCounts ? store.countSendRows({ ...base, status: "claimed", before }) : 0,
        ]);
        return {
          rows: markStuck(await withOrganizationNames(store, rows)),
          total,
          // The same filters but the status: what each status filter would list ("stuck" is part of "claimed").
          ...(counts ? { statusCounts: { ...counts, stuck: stuckCount } } : {}),
        };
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
      async (ctx) => {
        const { email, marked, user, opts } = await build(ctx);
        const assets = options.previewAssets;
        return {
          ...email,
          ...(email.html ? { html: withPreviewAssets(email.html, assets) } : {}),
          from: opts.from,
          to: user.email,
          ...(marked ? { marked: { ...marked, html: marked.html && withPreviewAssets(marked.html, assets) } } : {}),
        };
      },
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
