import { createAuthEndpoint, sessionMiddleware } from "better-auth/api";
import { track } from "../activity";
import { NAME_RE, ValidationError } from "../define";
import { backfill, createStore, type Owner } from "../store";
import type { NudgeOptions } from "../types";
import { refuse } from "./shared";

// zod is Better Auth's own dependency and is not resolvable from here, so bodies are checked by hand.
const bad = (error: string) => refuse("INVALID_INPUT", error);
const obj = (v: unknown, name: string): Record<string, unknown> | undefined => {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "object" || Array.isArray(v)) throw bad(`${name} must be an object`);
  return v as Record<string, unknown>;
};
const date = (v: unknown, name: string): Date => {
  const d = new Date(v as string | Date);
  if (typeof v !== "string" && !(v instanceof Date)) throw bad(`${name} must be a date`);
  if (Number.isNaN(d.getTime())) throw bad(`${name} must be a date`);
  return d;
};
const need = (v: unknown, name: string): string => {
  if (typeof v !== "string" || !v) throw bad(`${name} is required`);
  return v;
};

// Events the plugin records itself; a browser must not be able to forge them.
const MAX_CLIENT_DATA = 4096;
const OWN_EVENTS = new Set(["login", "email_verified", "member.invited", "member.added", "member.removed"]);

/**
 * Wraps a track or backfill call so a refused input becomes a 400. Anything else (a database error) goes on as a
 * 500, whose body Better Auth keeps generic.
 * @param run - The call.
 */
async function refuse400(run: () => Promise<unknown>): Promise<void> {
  try {
    await run();
  } catch (err) {
    throw err instanceof ValidationError ? bad(err.message) : err;
  }
}

/**
 * The three activity endpoints. The two server ones have no URL: only `auth.api.*` reaches them.
 * @param options - The nudge options (`clientEvents` is the browser allowlist).
 * @returns The endpoints, keyed as they appear on `auth.api`.
 */
export function trackEndpoints(options: NudgeOptions) {
  const clientEvents = new Set(options.clientEvents ?? []);
  return {
    nudgeTrack: createAuthEndpoint.serverOnly(
      {
        method: "POST",
        metadata: {
          $Infer: {
            body: {} as ({ userId: string; organizationId?: never } | { organizationId: string; userId?: never }) & {
              event: string;
              data?: Record<string, unknown>;
            },
          },
        },
      },
      async (ctx) => {
        const body = (ctx.body ?? {}) as Record<string, unknown>;
        if ((body.userId === undefined) === (body.organizationId === undefined))
          throw bad("exactly one of userId or organizationId is required");
        const owner: Owner =
          body.userId === undefined
            ? { organizationId: need(body.organizationId, "organizationId") }
            : need(body.userId, "userId");
        const event = need(body.event, "event");
        const data = obj(body.data, "data");
        await refuse400(() => track(createStore(ctx.context.adapter), owner, event, data));
        return { ok: true as const };
      },
    ),

    nudgeTrackSelf: createAuthEndpoint(
      "/nudge/track",
      {
        method: "POST",
        use: [sessionMiddleware],
        metadata: {
          $Infer: { body: {} as { event: string; organizationId?: string; data?: Record<string, unknown> } },
        },
      },
      async (ctx) => {
        const body = (ctx.body ?? {}) as Record<string, unknown>;
        const event = need(body.event, "event");
        if (OWN_EVENTS.has(event)) throw bad(`${event} is recorded by the server`);
        if (!NAME_RE.test(event)) throw bad(`invalid event name: ${event}`);
        if (!clientEvents.has(event)) throw refuse("EVENT_NOT_ALLOWED");
        const data = obj(body.data, "data");
        if (data && new TextEncoder().encode(JSON.stringify(data)).length > MAX_CLIENT_DATA) {
          throw refuse("DATA_TOO_LARGE");
        }
        const userId = ctx.context.session.user.id;
        let owner: Owner = userId;
        if (body.organizationId !== undefined) {
          const organizationId = need(body.organizationId, "organizationId");
          // Only a member may record an event for an organization (and only with the organization plugin installed).
          const plugin = ctx.context.options.plugins?.some((p) => p.id === "organization");
          const member =
            plugin &&
            (await ctx.context.adapter.findOne({
              model: "member",
              where: [
                { field: "organizationId", value: organizationId },
                { field: "userId", value: userId },
              ],
            }));
          if (!member) throw refuse("NOT_A_MEMBER");
          owner = { organizationId };
        }
        await refuse400(() => track(createStore(ctx.context.adapter), owner, event, data));
        return { ok: true as const };
      },
    ),

    nudgeBackfill: createAuthEndpoint.serverOnly(
      {
        method: "POST",
        metadata: {
          $Infer: {
            body: {} as {
              event: string;
              rows: Array<{ userId: string; firstAt: string | Date; lastAt: string | Date; count?: number }>;
            },
          },
        },
      },
      async (ctx) => {
        const body = (ctx.body ?? {}) as Record<string, unknown>;
        const event = need(body.event, "event");
        if (!Array.isArray(body.rows)) throw bad("rows must be an array");
        const rows = body.rows.map((r: Record<string, unknown>) => ({
          userId: need(r.userId, "userId"),
          firstAt: date(r.firstAt, "firstAt"),
          lastAt: date(r.lastAt, "lastAt"),
          count: typeof r.count === "number" ? r.count : undefined,
        }));
        let written = 0;
        await refuse400(async () => {
          written = await backfill(createStore(ctx.context.adapter), event, rows);
        });
        return { written };
      },
    ),
  };
}
