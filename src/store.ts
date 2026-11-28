import type { DBAdapter, Where } from "better-auth/types";
import { NAME_RE, ValidationError } from "./define";
import type { Category, Mode, NudgeUser, SendStatus } from "./types";

export interface Activity {
  id: string;
  key: string;
  userId: string;
  event: string;
  firstAt: Date;
  lastAt: Date;
  count: number;
  lastData?: Record<string, unknown> | null;
}
export interface SendRow {
  id: string;
  key: string;
  userId: string;
  sequence: string;
  /** The step id. */
  step: string;
  anchor: Date;
  mode: Exclude<Mode, "off">;
  category: Category;
  status: SendStatus;
  retryable: boolean;
  to: string;
  subject: string;
  providerId?: string | null;
  error?: string | null;
  attempts: number;
  createdAt: Date;
  sentAt?: Date | null;
}
/** A send to claim: the store sets attempts 1, createdAt now and retryable true. */
export type NewSend = Omit<SendRow, "id" | "attempts" | "createdAt" | "retryable">;
export interface SendPatch {
  status: SendStatus;
  retryable?: boolean;
  providerId?: string | null;
  error?: string | null;
  sentAt?: Date | null;
  subject?: string;
  to?: string;
}
export type Store = ReturnType<typeof createStore>;

export const MAX_ATTEMPTS = 3;
// Sequences come from the config and are few; this only beats the adapter's default limit of 100.
const MAX_SETTINGS = 1000;

const eq = (field: string, value: Where["value"]): Where => ({ field, value });
const activityKey = (userId: string, event: string) => `${userId}:${event}`;

function toUser(row: Record<string, unknown> | null): NudgeUser | null {
  if (!row) return null;
  return {
    ...(row as NudgeUser),
    name: (row.name as string) ?? null,
    emailVerified: row.emailVerified === true,
    banned: (row.banned as boolean) ?? null,
    role: (row.role as string) ?? null,
  };
}

/**
 * Runs a create that may hit a unique key; on failure, runs the fallback and rethrows only if the fallback found nothing.
 * Adapters throw different errors on a unique violation, so re-reading the row is the only portable test.
 * @param create - The insert.
 * @param fallback - What to do when the row already exists; returns false when it found no row.
 */
async function createOr(create: () => Promise<unknown>, fallback: () => Promise<boolean>): Promise<void> {
  try {
    await create();
  } catch (err) {
    if (!(await fallback())) throw err;
  }
}

/**
 * The only module that talks to the database, through the Better Auth adapter.
 * @param adapter - The Better Auth adapter (`ctx.context.adapter`).
 * @returns The store.
 */
export function createStore(adapter: DBAdapter) {
  const getActivity = (userId: string, event: string) =>
    adapter.findOne<Activity>({ model: "nudgeActivity", where: [eq("key", activityKey(userId, event))] });

  // incrementOne keeps count right when several tracks of the same event run at once.
  const bumpActivity = async (userId: string, event: string, at: Date, data?: Record<string, unknown>) =>
    (await adapter.incrementOne({
      model: "nudgeActivity",
      where: [eq("key", activityKey(userId, event))],
      increment: { count: 1 },
      set: { lastAt: at, lastData: data ?? null },
    })) !== null;

  const findSend = (key: string) => adapter.findOne<SendRow>({ model: "nudgeSend", where: [eq("key", key)] });

  const reclaim = async (key: string): Promise<boolean> => {
    const row = await findSend(key);
    if (row?.status !== "failed" || !row.retryable || row.attempts >= MAX_ATTEMPTS) return false;
    // The attempts guard makes this a compare-and-swap: of two racing reclaims, only one changes the row.
    const changed = await adapter.updateMany({
      model: "nudgeSend",
      where: [eq("key", key), eq("status", "failed"), eq("retryable", true), eq("attempts", row.attempts)],
      update: { status: "claimed", attempts: row.attempts + 1, error: null },
    });
    return changed > 0;
  };

  const sendFilters = (f: { sequence?: string; status?: SendStatus; to?: string }) =>
    [
      f.sequence === undefined ? null : eq("sequence", f.sequence),
      f.status === undefined ? null : eq("status", f.status),
      f.to === undefined ? null : eq("to", f.to),
    ].filter((w): w is Where => w !== null);

  return {
    getActivity,

    /** Records one occurrence of an event: count + 1, lastAt and lastData moved, firstAt set on the first one. */
    async upsertActivity(userId: string, event: string, at: Date, data?: Record<string, unknown>): Promise<void> {
      if (await bumpActivity(userId, event, at, data)) return;
      await createOr(
        () =>
          adapter.create({
            model: "nudgeActivity",
            data: {
              key: activityKey(userId, event),
              userId,
              event,
              firstAt: at,
              lastAt: at,
              count: 1,
              lastData: data ?? null,
            },
          }),
        () => bumpActivity(userId, event, at, data),
      );
    },

    /** Writes an activity row, keeping the earliest firstAt, the latest lastAt and the highest count. Used by backfill. */
    async mergeActivity(userId: string, event: string, firstAt: Date, lastAt: Date, count: number): Promise<void> {
      const key = activityKey(userId, event);
      const merge = async () => {
        const existing = await getActivity(userId, event);
        if (!existing) return false;
        await adapter.update({
          model: "nudgeActivity",
          where: [eq("key", key)],
          update: {
            firstAt: existing.firstAt < firstAt ? existing.firstAt : firstAt,
            lastAt: existing.lastAt > lastAt ? existing.lastAt : lastAt,
            count: Math.max(existing.count, count),
          },
        });
        return true;
      };
      if (await merge()) return;
      // A live track may create the row in between: then the create fails on the key and the merge runs.
      await createOr(
        () => adapter.create({ model: "nudgeActivity", data: { key, userId, event, firstAt, lastAt, count } }),
        merge,
      );
    },

    /**
     * One page of the activity rows of an event whose `field` is in [from, to], by key ascending.
     * Keyset paging on the unique key: no row is skipped or repeated when times tie or rows move out of the window.
     * @param after - The last key of the previous page, or null for the first page.
     */
    listActivity(
      event: string,
      field: "firstAt" | "lastAt",
      from: Date,
      to: Date,
      after: string | null,
      limit: number,
    ) {
      return adapter.findMany<Activity>({
        model: "nudgeActivity",
        where: [
          eq("event", event),
          { field, operator: "gte", value: from },
          { field, operator: "lte", value: to },
          ...(after === null ? [] : [{ field: "key", operator: "gt", value: after } as const]),
        ],
        sortBy: { field: "key", direction: "asc" },
        limit,
      });
    },

    /**
     * One page of the users created in [from, to], by id ascending (keyset paging, like listActivity).
     * @param after - The last id of the previous page, or null for the first page.
     */
    async listUsersCreated(from: Date, to: Date, after: string | null, limit: number): Promise<NudgeUser[]> {
      const rows = await adapter.findMany<Record<string, unknown>>({
        model: "user",
        where: [
          { field: "createdAt", operator: "gte", value: from },
          { field: "createdAt", operator: "lte", value: to },
          ...(after === null ? [] : [{ field: "id", operator: "gt", value: after } as const]),
        ],
        sortBy: { field: "id", direction: "asc" },
        limit,
      });
      return rows.map((r) => toUser(r) as NudgeUser);
    },

    async getUser(id: string): Promise<NudgeUser | null> {
      return toUser(await adapter.findOne<Record<string, unknown>>({ model: "user", where: [eq("id", id)] }));
    },

    findSend,

    /**
     * Claims a send key: "claimed", or "taken" when the key exists, unless the row failed with a retryable error
     * and has attempts left (then it is taken back to `claimed` with one more attempt). "duplicate" when the
     * create went through but another row has the same key: the database lacks the unique index, so this row is
     * failed (not retryable) and must not be sent.
     */
    async claimSend(row: NewSend): Promise<"claimed" | "taken" | "duplicate"> {
      let created: { id: string };
      try {
        created = await adapter.create<Record<string, unknown>, { id: string }>({
          model: "nudgeSend",
          data: { ...row, retryable: true, attempts: 1, createdAt: new Date() },
        });
      } catch (err) {
        if (!(await findSend(row.key))) throw err;
        return (await reclaim(row.key)) ? "claimed" : "taken";
      }
      const twins = await adapter.findMany({ model: "nudgeSend", where: [eq("key", row.key)], limit: 2 });
      if (twins.length < 2) return "claimed";
      await adapter.update({
        model: "nudgeSend",
        where: [eq("id", created.id)],
        update: {
          status: "failed",
          retryable: false,
          error: "duplicate claim (missing unique index on nudgeSend.key)",
        },
      });
      return "duplicate";
    },

    async finishSend(key: string, patch: SendPatch): Promise<void> {
      await adapter.update({ model: "nudgeSend", where: [eq("key", key)], update: patch });
    },

    /**
     * True when this step already went to this user (sent, or recorded in dry_run) after `since`, whatever the anchor.
     * Catches an anchor that candidates() derives from now, which changes the key on every run.
     */
    async hasSendSince(sequence: string, step: string, userId: string, mode: Exclude<Mode, "off">, since: Date) {
      const count = await adapter.count({
        model: "nudgeSend",
        where: [
          eq("userId", userId),
          eq("sequence", sequence),
          eq("step", step),
          eq("mode", mode),
          { field: "status", operator: "in", value: ["sent", "dry_run"] },
          { field: "createdAt", operator: "gt", value: since },
        ],
      });
      return count > 0;
    },

    /** Marketing emails really sent (status sent) to a user since a date: the daily budget. */
    countMarketingSentSince(userId: string, since: Date) {
      return adapter.count({
        model: "nudgeSend",
        where: [
          eq("userId", userId),
          eq("category", "marketing"),
          eq("status", "sent"),
          { field: "sentAt", operator: "gte", value: since },
        ],
      });
    },

    /** Modes chosen in the admin, only for sequences that have a setting row. */
    async getModes(): Promise<Record<string, Mode>> {
      const rows = await adapter.findMany<{ sequence: string; mode: Mode }>({
        model: "nudgeSetting",
        limit: MAX_SETTINGS,
      });
      return Object.fromEntries(rows.map((r) => [r.sequence, r.mode]));
    },

    async setMode(sequence: string, mode: Mode, by: string): Promise<void> {
      const update = { mode, updatedAt: new Date(), updatedBy: by };
      const overwrite = async () =>
        (await adapter.update({ model: "nudgeSetting", where: [eq("sequence", sequence)], update })) !== null;
      if (await overwrite()) return;
      await createOr(() => adapter.create({ model: "nudgeSetting", data: { sequence, ...update } }), overwrite);
    },

    /** True when the user unsubscribed from everything or from this sequence. */
    async isUnsubscribed(userId: string, sequence: string): Promise<boolean> {
      const count = await adapter.count({
        model: "nudgeUnsubscribe",
        where: [{ field: "key", operator: "in", value: [`${userId}:all`, `${userId}:${sequence}`] }],
      });
      return count > 0;
    },

    /** Idempotent: a second call for the same scope is a no-op. */
    async unsubscribe(userId: string, scope: string): Promise<void> {
      const key = `${userId}:${scope}`;
      const exists = async () =>
        (await adapter.findOne({ model: "nudgeUnsubscribe", where: [eq("key", key)] })) !== null;
      if (await exists()) return;
      await createOr(
        () => adapter.create({ model: "nudgeUnsubscribe", data: { key, userId, scope, createdAt: new Date() } }),
        exists,
      );
    },

    /** One page of sends, newest first, with the total for the same filters. */
    async listSends(f: { sequence?: string; status?: SendStatus; to?: string; offset: number; limit: number }) {
      const where = sendFilters(f);
      const [rows, total] = await Promise.all([
        adapter.findMany<SendRow>({
          model: "nudgeSend",
          where,
          sortBy: { field: "createdAt", direction: "desc" },
          offset: f.offset,
          limit: f.limit,
        }),
        adapter.count({ model: "nudgeSend", where }),
      ]);
      return { rows, total };
    },

    countSends(sequence: string, status: SendStatus, since: Date) {
      return adapter.count({
        model: "nudgeSend",
        where: [eq("sequence", sequence), eq("status", status), { field: "createdAt", operator: "gte", value: since }],
      });
    },
  };
}

/**
 * Fills nudgeActivity from a project's existing history, once at deployment.
 * An existing row keeps the earliest firstAt, the latest lastAt and the highest count.
 * @param store - The store.
 * @param event - The event name; "signup" and invalid names are refused (signup is read from user.createdAt).
 * @param rows - One row per user; count defaults to 1.
 * @returns The number of rows written.
 * @throws ValidationError on "signup" or an invalid event name.
 */
export async function backfill(
  store: Store,
  event: string,
  rows: Array<{ userId: string; firstAt: Date; lastAt: Date; count?: number }>,
): Promise<number> {
  if (event === "signup") throw new ValidationError("signup cannot be backfilled: it is read from user.createdAt");
  if (!NAME_RE.test(event)) throw new ValidationError(`invalid event name: ${event}`);
  for (const r of rows) await store.mergeActivity(r.userId, event, r.firstAt, r.lastAt, r.count ?? 1);
  return rows.length;
}
