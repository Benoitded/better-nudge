import type { DBAdapter, Where } from "better-auth/types";
import { NAME_RE, ValidationError } from "./define";
import type { Category, Mode, NudgeMember, NudgeOrganization, NudgeUser, SendStatus } from "./types";

export interface Activity {
  id: string;
  key: string;
  /** Null on an organization's row. */
  userId: string | null;
  /** Set on an organization's row. */
  organizationId?: string | null;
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
  /** Set for an organization sequence. */
  organizationId?: string | null;
  /** The candidates() row's ref, when it gave one. */
  ref?: string | null;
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
/** The filters of the send history; `before` keeps the rows created before a date (the stuck ones). */
export interface SendFilters {
  sequence?: string | undefined;
  status?: SendStatus | undefined;
  /** Part of the recipient address. */
  to?: string | undefined;
  before?: Date | undefined;
}
const STATUSES: SendStatus[] = ["claimed", "sent", "failed", "dry_run"];

export const MAX_ATTEMPTS = 3;
const BATCH = 500;
// Sequences come from the config and are few; this only beats the adapter's default limit of 100.
const MAX_SETTINGS = 1000;
/** The nudgeSetting row of the run lock; NAME_RE keeps a real sequence id from ever taking it. */
const LOCK = "$lock";

/**
 * Claimed rows created before this date are stuck: their run died or lost track of them in the middle of a send.
 * @param now - The current time.
 * @param sendTimeoutMs - The send time limit.
 * @returns The date.
 */
export const stuckBefore = (now: Date, sendTimeoutMs: number) => new Date(now.getTime() - 2 * sendTimeoutMs - 60_000);

const eq = (field: string, value: Where["value"]): Where => ({ field, value });
/** Whose activity: a user id, or an organization. */
export type Owner = string | { organizationId: string };
/** The unique key of an activity row. "org:" keeps an organization's apart from a user's, even when both tables number their ids alike. */
export const activityKey = (owner: Owner, event: string) =>
  typeof owner === "string" ? `${owner}:${event}` : `org:${owner.organizationId}:${event}`;
const ownerColumns = (owner: Owner) =>
  typeof owner === "string" ? { userId: owner } : { organizationId: owner.organizationId };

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
  const getActivity = (owner: Owner, event: string) =>
    adapter.findOne<Activity>({ model: "nudgeActivity", where: [eq("key", activityKey(owner, event))] });

  // incrementOne keeps count right when several tracks of the same event run at once.
  const bumpActivity = async (owner: Owner, event: string, at: Date, data?: Record<string, unknown>) =>
    (await adapter.incrementOne({
      model: "nudgeActivity",
      where: [eq("key", activityKey(owner, event))],
      increment: { count: 1 },
      set: { lastAt: at, lastData: data ?? null },
    })) !== null;

  const findSend = (key: string) => adapter.findOne<SendRow>({ model: "nudgeSend", where: [eq("key", key)] });

  /**
   * The rows whose `field` is one of `values`, 500 values per `in` query, each chunk read by keyset pages on `by`.
   * @param by - A unique field to page on; when it is `field` itself, one query per chunk is enough.
   * @param and - More conditions every row must meet (optional).
   */
  const findIn = async <T extends Record<string, unknown>>(
    model: string,
    field: string,
    values: string[],
    by: string,
    and: Where[] = [],
  ) => {
    const out: T[] = [];
    const unique = [...new Set(values)];
    for (let i = 0; i < unique.length; i += BATCH) {
      const chunk = unique.slice(i, i + BATCH);
      let after: unknown = null;
      for (;;) {
        const page: T[] = await adapter.findMany<T>({
          model,
          where: [
            { field, operator: "in", value: chunk },
            ...and,
            ...(after === null ? [] : [{ field: by, operator: "gt", value: after as string } as const]),
          ],
          sortBy: { field: by, direction: "asc" },
          limit: BATCH,
        });
        out.push(...page);
        if (page.length < BATCH || field === by) break;
        after = page[page.length - 1][by];
      }
    }
    return out;
  };

  const reclaim = async (key: string): Promise<boolean> => {
    const row = await findSend(key);
    if (row?.status !== "failed" || !row.retryable || row.attempts >= MAX_ATTEMPTS) return false;
    // The attempts guard makes this a compare-and-swap: of two racing reclaims, only one changes the row.
    const changed = await adapter.updateMany({
      model: "nudgeSend",
      where: [eq("key", key), eq("status", "failed"), eq("retryable", true), eq("attempts", row.attempts)],
      // createdAt restarts so the stuck clock times this attempt, not the first one.
      update: { status: "claimed", attempts: row.attempts + 1, error: null, createdAt: new Date() },
    });
    return changed > 0;
  };

  const sendFilters = (f: SendFilters) =>
    [
      f.sequence === undefined ? null : eq("sequence", f.sequence),
      f.status === undefined ? null : eq("status", f.status),
      // Part of the address, in any case. shortcut: a `%` or `_` typed in it is a LIKE wildcard on the Kysely and
      // Drizzle adapters (they take no ESCAPE clause, SQLite has no default one), so it can only widen the match;
      // escape it once Better Auth's `contains` does.
      f.to === undefined ? null : ({ field: "to", operator: "contains", value: f.to, mode: "insensitive" } as Where),
      f.before === undefined ? null : ({ field: "createdAt", operator: "lt", value: f.before } as Where),
    ].filter((w): w is Where => w !== null);

  return {
    getActivity,

    /** The activity rows with these keys (see `activityKey`), by key; keys with no row are left out. */
    async findActivities(keys: string[]): Promise<Map<string, Activity>> {
      const rows = await findIn<Activity & Record<string, unknown>>("nudgeActivity", "key", keys, "key");
      return new Map(rows.map((r) => [r.key, r]));
    },

    /** Records one occurrence of an event: count + 1, lastAt and lastData moved, firstAt set on the first one. */
    async upsertActivity(owner: Owner, event: string, at: Date, data?: Record<string, unknown>): Promise<void> {
      if (await bumpActivity(owner, event, at, data)) return;
      await createOr(
        () =>
          adapter.create({
            model: "nudgeActivity",
            data: {
              key: activityKey(owner, event),
              ...ownerColumns(owner),
              event,
              firstAt: at,
              lastAt: at,
              count: 1,
              lastData: data ?? null,
            },
          }),
        () => bumpActivity(owner, event, at, data),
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

    /** Deletes an organization's activity rows (the organization was deleted: nothing cascades to them). */
    deleteOrganizationActivity(organizationId: string): Promise<number> {
      return adapter.deleteMany({ model: "nudgeActivity", where: [eq("organizationId", organizationId)] });
    },

    /** One page of the organizations created in [from, to], by id ascending (keyset paging, like listUsersCreated). */
    listOrganizationsCreated(from: Date, to: Date, after: string | null, limit: number) {
      return adapter.findMany<NudgeOrganization>({
        model: "organization",
        where: [
          { field: "createdAt", operator: "gte", value: from },
          { field: "createdAt", operator: "lte", value: to },
          ...(after === null ? [] : [{ field: "id", operator: "gt", value: after } as const]),
        ],
        sortBy: { field: "id", direction: "asc" },
        limit,
      });
    },

    /** The organizations with these ids, by id; unknown ids are left out. */
    async getOrganizations(ids: string[]): Promise<Map<string, NudgeOrganization>> {
      const rows = await findIn<NudgeOrganization>("organization", "id", ids, "id");
      return new Map(rows.map((r) => [r.id, r]));
    },

    /** The members of these organizations, by organization; organizations with none are left out. */
    async listMembers(organizationIds: string[]): Promise<Map<string, NudgeMember[]>> {
      const rows = await findIn<NudgeMember>("member", "organizationId", organizationIds, "id");
      const out = new Map<string, NudgeMember[]>();
      for (const m of rows) out.set(m.organizationId, [...(out.get(m.organizationId) ?? []), m]);
      return out;
    },

    async getUser(id: string): Promise<NudgeUser | null> {
      return toUser(await adapter.findOne<Record<string, unknown>>({ model: "user", where: [eq("id", id)] }));
    },

    /** The users with these ids, by id; unknown ids are left out. */
    async getUsers(ids: string[]): Promise<Map<string, NudgeUser>> {
      const rows = await findIn<Record<string, unknown>>("user", "id", ids, "id");
      return new Map(rows.map((r) => [r.id as string, toUser(r) as NudgeUser]));
    },

    findSend,

    /** The send rows with these keys, by key; keys with no row are left out. */
    async findSends(keys: string[]): Promise<Map<string, SendRow>> {
      const rows = await findIn<SendRow & Record<string, unknown>>("nudgeSend", "key", keys, "key");
      return new Map(rows.map((r) => [r.key, r]));
    },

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
     * The sends of a sequence in a mode to these users created after `since`, any step and anchor, that may have left:
     * sent or recorded in dry_run, still claimed (a crash mid-send) or failed for good (a timeout, `retryable: false`).
     * A step that already went to a user after its anchor is not sent again, even when candidates() derives the anchor
     * from now, which changes the key on every run; when in doubt, it is missed rather than sent twice.
     */
    async sendsSince(sequence: string, mode: Exclude<Mode, "off">, userIds: string[], since: Date): Promise<SendRow[]> {
      const rows = await findIn<SendRow & Record<string, unknown>>("nudgeSend", "userId", userIds, "key", [
        eq("sequence", sequence),
        eq("mode", mode),
        { field: "status", operator: "in", value: ["sent", "dry_run", "claimed", "failed"] },
        { field: "createdAt", operator: "gt", value: since },
      ]);
      // A retryable failure did not leave: the send threw before the provider took it.
      return rows.filter((r) => r.status !== "failed" || !r.retryable);
    },

    /** Marketing emails really sent (status sent) to each of these users since a date: the daily budget. Users with none are left out. */
    async countMarketingSentSince(userIds: string[], since: Date): Promise<Map<string, number>> {
      const rows = await findIn<{ userId: string }>("nudgeSend", "userId", userIds, "key", [
        eq("category", "marketing"),
        eq("status", "sent"),
        { field: "sentAt", operator: "gte", value: since },
      ]);
      const out = new Map<string, number>();
      for (const r of rows) out.set(r.userId, (out.get(r.userId) ?? 0) + 1);
      return out;
    },

    /** Modes chosen in the admin, only for sequences that have a setting row. */
    async getModes(): Promise<Record<string, Mode>> {
      const rows = await adapter.findMany<{ sequence: string; mode: Mode }>({
        model: "nudgeSetting",
        where: [{ field: "sequence", operator: "ne", value: LOCK }],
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

    /**
     * Takes the run lock: a create on the unique sequence "$lock"; when it exists and is older than staleMs, an
     * update conditioned on the previous holder, then a read to confirm (of two takeovers, only one matches).
     * @param runId - This run's id, stored in updatedBy.
     * @param now - The run time, stored in updatedAt.
     * @param staleMs - Age after which the holder is presumed dead.
     * @returns True when this run holds the lock.
     */
    async acquireLock(runId: string, now: Date, staleMs: number): Promise<boolean> {
      const where = [eq("sequence", LOCK)];
      for (let attempt = 0; ; attempt++) {
        try {
          await adapter.create({
            model: "nudgeSetting",
            data: { sequence: LOCK, mode: "off", updatedAt: now, updatedBy: runId },
          });
          return true;
        } catch (err) {
          const held = await adapter.findOne<{ updatedAt: Date; updatedBy: string }>({ model: "nudgeSetting", where });
          // Released between the create and the read: try the create once more.
          if (!held && attempt === 0) continue;
          if (!held) throw err;
          if (now.getTime() - new Date(held.updatedAt).getTime() <= staleMs) return false;
          await adapter.updateMany({
            model: "nudgeSetting",
            where: [...where, eq("updatedBy", held.updatedBy)],
            update: { updatedBy: runId, updatedAt: now },
          });
          const after = await adapter.findOne<{ updatedBy: string }>({ model: "nudgeSetting", where });
          return after?.updatedBy === runId;
        }
      }
    },

    /** The lock holder's heartbeat: moves updatedAt, only if this run still holds the lock. */
    /** Moves the lock's clock; false when another run took the lock over (this one went stale). */
    async refreshLock(runId: string, at: Date): Promise<boolean> {
      const held = await adapter.updateMany({
        model: "nudgeSetting",
        where: [eq("sequence", LOCK), eq("updatedBy", runId)],
        update: { updatedAt: at },
      });
      return held > 0;
    },

    /** Frees the run lock, only if this run still holds it. */
    async releaseLock(runId: string): Promise<void> {
      await adapter.deleteMany({ model: "nudgeSetting", where: [eq("sequence", LOCK), eq("updatedBy", runId)] });
    },

    /** The claimed rows created before a date (see stuckBefore). */
    countStuck(before: Date) {
      return adapter.count({
        model: "nudgeSend",
        where: [eq("status", "claimed"), { field: "createdAt", operator: "lt", value: before }],
      });
    },

    /** Clears the `lastData` of activity last seen before a date (retention). */
    clearActivityData(before: Date): Promise<number> {
      return adapter.updateMany({
        model: "nudgeActivity",
        where: [
          { field: "lastAt", operator: "lt", value: before },
          { field: "lastData", operator: "ne", value: null },
        ],
        update: { lastData: null },
      });
    },

    /** Deletes the send rows created before a date. */
    purgeSends(before: Date): Promise<number> {
      return adapter.deleteMany({ model: "nudgeSend", where: [{ field: "createdAt", operator: "lt", value: before }] });
    },

    /** True when the user unsubscribed from everything or from this sequence. */
    async isUnsubscribed(userId: string, sequence: string): Promise<boolean> {
      const count = await adapter.count({
        model: "nudgeUnsubscribe",
        where: [{ field: "key", operator: "in", value: [`${userId}:all`, `${userId}:${sequence}`] }],
      });
      return count > 0;
    },

    /** The unsubscribe scopes of these users ("all", "suppressed" or a sequence id), by user; users with none are left out. */
    async unsubscribedScopes(userIds: string[]): Promise<Map<string, Set<string>>> {
      const rows = await findIn<{ userId: string; scope: string }>("nudgeUnsubscribe", "userId", userIds, "key");
      const out = new Map<string, Set<string>>();
      for (const r of rows) out.set(r.userId, (out.get(r.userId) ?? new Set()).add(r.scope));
      return out;
    },

    /** Idempotent: a second call for the same scope is a no-op and keeps the first reason. */
    async unsubscribe(userId: string, scope: string, reason?: string): Promise<void> {
      const key = `${userId}:${scope}`;
      const exists = async () =>
        (await adapter.findOne({ model: "nudgeUnsubscribe", where: [eq("key", key)] })) !== null;
      if (await exists()) return;
      await createOr(
        () =>
          adapter.create({
            model: "nudgeUnsubscribe",
            data: { key, userId, scope, reason: reason ?? null, createdAt: new Date() },
          }),
        exists,
      );
    },

    /** Removes an unsubscribe row; a scope with none is a no-op. */
    async resubscribe(userId: string, scope: string): Promise<void> {
      await adapter.deleteMany({ model: "nudgeUnsubscribe", where: [eq("key", `${userId}:${scope}`)] });
    },

    /** A user's unsubscribe rows, oldest first (a few at most: "all", "suppressed" and one per sequence). */
    async listUnsubscribes(userId: string): Promise<Array<{ scope: string; reason: string | null; createdAt: Date }>> {
      const rows = await adapter.findMany<{ scope: string; reason?: string | null; createdAt: Date }>({
        model: "nudgeUnsubscribe",
        where: [eq("userId", userId)],
        sortBy: { field: "createdAt", direction: "asc" },
        limit: MAX_SETTINGS,
      });
      return rows.map((r) => ({ scope: r.scope, reason: r.reason ?? null, createdAt: r.createdAt }));
    },

    /** A user's activity rows, one per event (events are few: the reserved ones and clientEvents). */
    listUserActivity(userId: string) {
      return adapter.findMany<Activity>({
        model: "nudgeActivity",
        where: [eq("userId", userId)],
        sortBy: { field: "key", direction: "asc" },
        limit: MAX_SETTINGS,
      });
    },

    /**
     * A user's sends, newest first.
     * @param limit - At most this many (optional); without it every row, read by keyset pages on the key.
     */
    async listUserSends(userId: string, limit?: number): Promise<SendRow[]> {
      if (limit !== undefined) {
        return adapter.findMany<SendRow>({
          model: "nudgeSend",
          where: [eq("userId", userId)],
          sortBy: { field: "createdAt", direction: "desc" },
          limit,
        });
      }
      const rows = await findIn<SendRow & Record<string, unknown>>("nudgeSend", "userId", [userId], "key");
      return rows.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
    },

    /** The user with this email, tried as given then lowercased (Better Auth stores emails lowercased). */
    async findUserByEmail(email: string): Promise<NudgeUser | null> {
      const find = async (value: string) =>
        toUser(await adapter.findOne<Record<string, unknown>>({ model: "user", where: [eq("email", value)] }));
      const lower = email.trim().toLowerCase();
      return (await find(email)) ?? (lower === email ? null : await find(lower));
    },

    /** One page of sends, newest first, with the total for the same filters. */
    async listSends(f: SendFilters & { offset: number; limit: number }) {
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

    /** The send rows of a sequence (of one step with `step`) in a status, created since a date. */
    countSends(sequence: string, status: SendStatus, since: Date, step?: string) {
      return adapter.count({
        model: "nudgeSend",
        where: [
          eq("sequence", sequence),
          ...(step === undefined ? [] : [eq("step", step)]),
          eq("status", status),
          { field: "createdAt", operator: "gte", value: since },
        ],
      });
    },

    /** The rows matching the filters. */
    countSendRows(f: SendFilters) {
      return adapter.count({ model: "nudgeSend", where: sendFilters(f) });
    },

    /** The rows matching the filters (sequence, part of the address, created before), by status. */
    async countSendsByStatus(f: Omit<SendFilters, "status">) {
      const counts = await Promise.all(
        STATUSES.map((status) => adapter.count({ model: "nudgeSend", where: sendFilters({ ...f, status }) })),
      );
      return Object.fromEntries(STATUSES.map((status, i) => [status, counts[i]])) as Record<SendStatus, number>;
    },

    /**
     * The newest send rows of a sequence since a date, only their date, status and step, at most `cap` of them: what
     * the admin's daily bars and, below the cap, its 30 day counts are counted from.
     */
    recentSends(sequence: string, since: Date, cap: number) {
      return adapter.findMany<{ createdAt: Date; status: SendStatus; step: string }>({
        model: "nudgeSend",
        where: [eq("sequence", sequence), { field: "createdAt", operator: "gte", value: since }],
        select: ["createdAt", "status", "step"],
        sortBy: { field: "createdAt", direction: "desc" },
        limit: cap,
      });
    },

    /** Unsubscribe rows created since a date, of these scopes (a resubscribe deletes its row). */
    countUnsubscribesSince(since: Date, scopes: string[]) {
      return adapter.count({
        model: "nudgeUnsubscribe",
        where: [
          { field: "createdAt", operator: "gte", value: since },
          { field: "scope", operator: "in", value: scopes },
        ],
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
