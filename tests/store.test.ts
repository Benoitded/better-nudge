import { betterAuth } from "better-auth";
import { memoryAdapter } from "better-auth/adapters/memory";
import type { DBAdapter } from "better-auth/types";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { on, sequence, step } from "../src/define";
import { nudge } from "../src/plugin";
import {
  type Activity,
  activityKey,
  backfill,
  createStore,
  type NewSend,
  type SendPatch,
  type Store,
} from "../src/store";
import type { NudgeOptions } from "../src/types";
import { makeAuth } from "./helpers/makeAuth";

const options: NudgeOptions = {
  secret: "test-nudge-secret-test-nudge-secret",
  from: "test@example.com",
  send: async () => {},
  canReceive: () => true,
  sequences: [
    sequence("a", {
      start: on("signup"),
      steps: [step("1d", { id: "1d", template: () => ({ subject: "s", text: "t" }) })],
    }),
  ],
};

let adapter: DBAdapter;
let store: Store;
let close: () => Promise<void>;
let n = 0;

beforeAll(async () => {
  const pg = await makeAuth(options);
  adapter = pg.adapter;
  close = pg.close;
  store = createStore(adapter);
});
afterAll(() => close());

async function makeUser(createdAt = new Date()): Promise<string> {
  n++;
  const user = await adapter.create<{ id: string }>({
    model: "user",
    data: { name: `u${n}`, email: `u${n}@example.com`, emailVerified: false, createdAt, updatedAt: createdAt },
  });
  return user.id;
}

/** Creates `count` users, each tracking `event` once at `at(i)`. */
async function trackMany(count: number, event: string, at: (i: number) => Date): Promise<void> {
  for (let chunk = 0; chunk < count; chunk += 100) {
    await Promise.all(
      Array.from({ length: Math.min(100, count - chunk) }, async (_, i) => {
        await store.upsertActivity(await makeUser(), event, at(chunk + i));
      }),
    );
  }
}

/** Reads every lastAt page of `event` in [from, to] by following the key cursor, 500 rows a page. */
async function pageActivity(event: string, from: Date, to: Date): Promise<Activity[][]> {
  const pages: Activity[][] = [];
  let after: string | null = null;
  for (;;) {
    const page = await store.listActivity(event, "lastAt", from, to, after, 500);
    if (page.length === 0) return pages;
    pages.push(page);
    after = page[page.length - 1].key;
  }
}

function newSend(userId: string, key: string, patch: Partial<NewSend> = {}): NewSend {
  return {
    key,
    userId,
    sequence: "a",
    step: "1d",
    anchor: new Date("2026-01-01T00:00:00Z"),
    mode: "live",
    category: "marketing",
    status: "claimed",
    to: "x@example.com",
    subject: "s",
    ...patch,
  };
}

describe("database", () => {
  it("runs on the adapter NUDGE_TEST_DB names", () => {
    const ids: Record<string, string> = { "drizzle-pg": "drizzle", "prisma-sqlite": "prisma" };
    expect(adapter.id).toBe(ids[process.env.NUDGE_TEST_DB ?? ""] ?? "kysely");
  });

  it("a second create on a unique key throws (nudgeActivity.key, nudgeSend.key, nudgeSetting.sequence, nudgeUnsubscribe.key)", async () => {
    const userId = await makeUser();
    const send = { ...newSend(userId, `dup:${userId}`), retryable: true, attempts: 1, createdAt: new Date() };
    const setting = { sequence: `dup-${userId}`.toLowerCase(), mode: "off", updatedAt: new Date(), updatedBy: "t" };
    const unsub = { key: `dup:${userId}`, userId, scope: "all", createdAt: new Date() };
    const now = new Date();
    const activity = { key: `dup:${userId}`, userId, event: "dup", firstAt: now, lastAt: now, count: 1 };
    for (const [model, data] of [
      ["nudgeActivity", activity],
      ["nudgeSend", send],
      ["nudgeSetting", setting],
      ["nudgeUnsubscribe", unsub],
    ] as const) {
      await adapter.create({ model, data });
      await expect(adapter.create({ model, data })).rejects.toThrow();
    }
    // Other tests read every setting row.
    await adapter.deleteMany({ model: "nudgeSetting", where: [{ field: "sequence", value: setting.sequence }] });
  });
});

describe("activity", () => {
  it("upsertActivity twice keeps firstAt, moves lastAt, count 2, lastData from second call", async () => {
    const userId = await makeUser();
    const t1 = new Date("2026-01-01T00:00:00Z");
    const t2 = new Date("2026-01-02T00:00:00Z");
    await store.upsertActivity(userId, "search", t1, { city: "Paris" });
    await store.upsertActivity(userId, "search", t2, { city: "Suresnes" });
    const a = await store.getActivity(userId, "search");
    expect(a?.firstAt).toEqual(t1);
    expect(a?.lastAt).toEqual(t2);
    expect(a?.count).toBe(2);
    expect(a?.lastData).toEqual({ city: "Suresnes" });
  });

  it("upsertActivity concurrently (Promise.all of 5) ends with count 5 and one row", async () => {
    const userId = await makeUser();
    await Promise.all(Array.from({ length: 5 }, () => store.upsertActivity(userId, "race", new Date())));
    expect((await store.getActivity(userId, "race"))?.count).toBe(5);
    expect(await adapter.count({ model: "nudgeActivity", where: [{ field: "userId", value: userId }] })).toBe(1);
  });

  it('backfill keeps the earliest firstAt and the latest lastAt; backfill("signup") throws', async () => {
    const userId = await makeUser();
    const d = (day: number) => new Date(`2026-01-${String(day).padStart(2, "0")}T00:00:00Z`);
    await store.upsertActivity(userId, "analyse", d(10));
    const written = await backfill(store, "analyse", [{ userId, firstAt: d(5), lastAt: d(8), count: 3 }]);
    expect(written).toBe(1);
    let a = await store.getActivity(userId, "analyse");
    expect(a?.firstAt).toEqual(d(5));
    expect(a?.lastAt).toEqual(d(10));
    expect(a?.count).toBe(3);
    await backfill(store, "analyse", [{ userId, firstAt: d(7), lastAt: d(20) }]);
    a = await store.getActivity(userId, "analyse");
    expect(a?.firstAt).toEqual(d(5));
    expect(a?.lastAt).toEqual(d(20));
    await expect(backfill(store, "signup", [{ userId, firstAt: d(1), lastAt: d(1) }])).rejects.toThrow();
  });

  it("backfill alongside live tracking: a create that loses the race falls back to the merge", async () => {
    const userId = await makeUser();
    const d = (day: number) => new Date(`2026-01-${String(day).padStart(2, "0")}T00:00:00Z`);
    await store.upsertActivity(userId, "raced", d(10));
    // The first read misses the row a live track has just written, as in a real race.
    let misses = 1;
    const racy = createStore({
      ...adapter,
      findOne: async (args) => (args.model === "nudgeActivity" && misses-- > 0 ? null : adapter.findOne(args)),
    } as DBAdapter);
    await backfill(racy, "raced", [{ userId, firstAt: d(2), lastAt: d(3), count: 4 }]);
    expect(await store.getActivity(userId, "raced")).toMatchObject({ firstAt: d(2), lastAt: d(10), count: 4 });
  });

  it("backfill refuses an invalid event name", async () => {
    const d = new Date();
    await expect(backfill(store, "Bad:Name", [{ userId: "u", firstAt: d, lastAt: d }])).rejects.toThrow(
      "invalid event name: Bad:Name",
    );
  });

  it("listActivity pages: 1200 rows, pages of 500 return 500/500/200 via the cursor", async () => {
    const base = Date.parse("2025-01-01T00:00:00Z");
    await trackMany(1200, "page", (i) => new Date(base + i * 60_000));
    const pages = await pageActivity("page", new Date(base), new Date(base + 2000 * 60_000));
    expect(pages.map((p) => p.length)).toEqual([500, 500, 200]);
    const keys = pages.flat().map((a) => a.key);
    expect(keys).toEqual([...keys].sort());
    expect(new Set(keys).size).toBe(1200);
  });

  it("listActivity returns 1200 rows with an identical lastAt exactly once across pages", async () => {
    const at = new Date("2025-06-01T00:00:00Z");
    await trackMany(1200, "tie", () => at);
    const rows = (await pageActivity("tie", at, at)).flat();
    expect(rows).toHaveLength(1200);
    expect(new Set(rows.map((a) => a.key)).size).toBe(1200);
  });
});

describe("sends", () => {
  it("claimSend returns true then false for the same key; Promise.all of 5 claims → exactly one true", async () => {
    const userId = await makeUser();
    expect(await store.claimSend(newSend(userId, `k1:${userId}`))).toBe("claimed");
    expect(await store.claimSend(newSend(userId, `k1:${userId}`))).toBe("taken");
    const results = await Promise.all(
      Array.from({ length: 5 }, () => store.claimSend(newSend(userId, `k2:${userId}`))),
    );
    expect(results.filter((r) => r === "claimed")).toHaveLength(1);
  });

  it("claimSend reclaims a failed retryable row until attempts reaches 3", async () => {
    const userId = await makeUser();
    const key = `retry:${userId}`;
    for (let attempt = 1; attempt <= 3; attempt++) {
      expect(await store.claimSend(newSend(userId, key))).toBe("claimed");
      expect((await store.findSend(key))?.attempts).toBe(attempt);
      await store.finishSend(key, { status: "failed", error: "boom" });
    }
    expect(await store.claimSend(newSend(userId, key))).toBe("taken");
  });

  it("claimSend reclaims concurrently once: Promise.all of 5 on a failed key → exactly one true, attempts 2", async () => {
    const userId = await makeUser();
    const key = `race-retry:${userId}`;
    await store.claimSend(newSend(userId, key));
    await store.finishSend(key, { status: "failed", retryable: true, error: "boom" });
    const results = await Promise.all(Array.from({ length: 5 }, () => store.claimSend(newSend(userId, key))));
    expect(results.filter((r) => r === "claimed")).toHaveLength(1);
    expect(await store.findSend(key)).toMatchObject({ status: "claimed", attempts: 2 });
  });

  it("claimSend never reclaims a failed row with retryable false, nor a claimed row", async () => {
    const userId = await makeUser();
    await store.claimSend(newSend(userId, `nr:${userId}`));
    await store.finishSend(`nr:${userId}`, { status: "failed", retryable: false, error: "send timed out" });
    expect(await store.claimSend(newSend(userId, `nr:${userId}`))).toBe("taken");
    await store.claimSend(newSend(userId, `cl:${userId}`));
    expect(await store.claimSend(newSend(userId, `cl:${userId}`))).toBe("taken");
    expect((await store.findSend(`cl:${userId}`))?.attempts).toBe(1);
  });

  it("claimSend on a database without the unique index: the duplicate is failed and not claimed", async () => {
    // The memory adapter does not enforce `unique`, like a hand-written schema that lost the index.
    const auth = betterAuth({ database: memoryAdapter({}), plugins: [nudge(options)] });
    const mem = (await auth.$context).adapter as DBAdapter;
    const memStore = createStore(mem);
    const now = new Date();
    const user = await mem.create<{ id: string }>({
      model: "user",
      data: { name: "m", email: "m@example.com", emailVerified: false, createdAt: now, updatedAt: now },
    });
    const userId = user.id;
    const key = `nouniq:${userId}`;
    expect(await memStore.claimSend(newSend(userId, key))).toBe("claimed");
    expect(await memStore.claimSend(newSend(userId, key))).toBe("duplicate");
    const rows = await mem.findMany<{ status: string; retryable: boolean; error: string | null }>({
      model: "nudgeSend",
      where: [{ field: "key", value: key }],
    });
    expect(rows.map((r) => r.status).sort()).toEqual(["claimed", "failed"]);
    expect(rows.find((r) => r.status === "failed")).toMatchObject({
      retryable: false,
      error: "duplicate claim (missing unique index on nudgeSend.key)",
    });
  });

  it("countMarketingSentSince ignores transactional, dry_run and rows older than since", async () => {
    const userId = await makeUser();
    const since = new Date("2026-06-01T00:00:00Z");
    const rows: Array<[string, Partial<NewSend>, Date]> = [
      ["m1", {}, new Date("2026-06-02T00:00:00Z")],
      ["m2", {}, new Date("2026-06-03T00:00:00Z")],
      ["old", {}, new Date("2026-05-01T00:00:00Z")],
      ["tx", { category: "transactional" }, new Date("2026-06-02T00:00:00Z")],
      ["dry", { mode: "dry_run", status: "dry_run" }, new Date("2026-06-02T00:00:00Z")],
    ];
    for (const [name, patch, sentAt] of rows) {
      const key = `${name}:${userId}`;
      await store.claimSend(newSend(userId, key, patch));
      await store.finishSend(key, { status: patch.status === "dry_run" ? "dry_run" : "sent", sentAt });
    }
    expect((await store.countMarketingSentSince([userId, "nobody"], since)).get(userId)).toBe(2);
  });

  it("listSends filters and counts, countSends counts since a date", async () => {
    const userId = await makeUser();
    await store.claimSend(newSend(userId, `ls1:${userId}`, { sequence: "ls", to: "ls@example.com" }));
    await store.claimSend(newSend(userId, `ls2:${userId}`, { sequence: "ls" }));
    await store.finishSend(`ls2:${userId}`, { status: "sent", sentAt: new Date() });
    const all = await store.listSends({ sequence: "ls", offset: 0, limit: 10 });
    expect(all.total).toBe(2);
    expect(all.rows).toHaveLength(2);
    const sent = await store.listSends({ sequence: "ls", status: "sent", offset: 0, limit: 10 });
    expect(sent.rows.map((r) => r.key)).toEqual([`ls2:${userId}`]);
    const to = await store.listSends({ to: "ls@example.com", offset: 0, limit: 10 });
    expect(to.rows.map((r) => r.key)).toEqual([`ls1:${userId}`]);
    expect(await store.countSends("ls", "sent", new Date(Date.now() - 60_000))).toBe(1);
    expect(await store.countSends("ls", "sent", new Date(Date.now() + 60_000))).toBe(0);
  });
});

describe("settings and unsubscribes", () => {
  it("getModes returns only sequences with a setting; setMode overwrites", async () => {
    expect(await store.getModes()).toEqual({});
    await store.setMode("a", "live", "admin1");
    await store.setMode("a", "off", "admin2");
    expect(await store.getModes()).toEqual({ a: "off" });
  });

  it('unsubscribe all blocks every sequence; unsubscribe "a" blocks a only; calling twice does not throw', async () => {
    const u1 = await makeUser();
    const u2 = await makeUser();
    await store.unsubscribe(u1, "all");
    await store.unsubscribe(u1, "all");
    expect(await store.isUnsubscribed(u1, "a")).toBe(true);
    expect(await store.isUnsubscribed(u1, "b")).toBe(true);
    await store.unsubscribe(u2, "a");
    await store.unsubscribe(u2, "a");
    expect(await store.isUnsubscribed(u2, "a")).toBe(true);
    expect(await store.isUnsubscribed(u2, "b")).toBe(false);
  });
});

describe("run lock", () => {
  const T = new Date("2026-06-01T12:00:00Z");
  const STALE = 300_000;
  const holder = async () =>
    (
      await adapter.findOne<{ updatedBy: string }>({
        model: "nudgeSetting",
        where: [{ field: "sequence", value: "$lock" }],
      })
    )?.updatedBy;

  it("one holder at a time; only the holder releases it; getModes never shows it", async () => {
    expect(await store.acquireLock("r1", T, STALE)).toBe(true);
    expect(await store.acquireLock("r2", T, STALE)).toBe(false);
    expect(await store.getModes()).not.toHaveProperty("$lock");
    await store.releaseLock("r2");
    expect(await holder()).toBe("r1");
    await store.releaseLock("r1");
    expect(await holder()).toBeUndefined();
    expect(await store.acquireLock("r2", T, STALE)).toBe(true);
    await store.releaseLock("r2");
  });

  it("five concurrent acquires: exactly one wins", async () => {
    const results = await Promise.all(["a", "b", "c", "d", "e"].map((id) => store.acquireLock(id, T, STALE)));
    expect(results.filter(Boolean)).toHaveLength(1);
    await store.releaseLock((await holder()) as string);
  });

  it("a stale lock is taken over by exactly one of five concurrent runs", async () => {
    expect(await store.acquireLock("dead", new Date(T.getTime() - STALE - 1), STALE)).toBe(true);
    const ids = ["a", "b", "c", "d", "e"];
    const results = await Promise.all(ids.map((id) => store.acquireLock(id, T, STALE)));
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(await holder()).toBe(ids[results.indexOf(true)]);
    // The dead run's late release does not free the new holder's lock.
    await store.releaseLock("dead");
    expect(await holder()).toBe(ids[results.indexOf(true)]);
    await store.releaseLock(ids[results.indexOf(true)]);
  });

  it("countStuck counts claimed rows created before a date; purgeSends deletes rows created before it", async () => {
    const userId = await makeUser();
    const old = new Date("2001-01-01T00:00:00Z");
    for (const [key, status] of [
      [`stuck1:${userId}`, "claimed"],
      [`stuck2:${userId}`, "sent"],
    ] as const) {
      await adapter.create({
        model: "nudgeSend",
        data: { ...newSend(userId, key, { status }), retryable: true, attempts: 1, createdAt: old },
      });
    }
    await store.claimSend(newSend(userId, `fresh:${userId}`));
    const cut = new Date("2001-01-02T00:00:00Z");
    expect(await store.countStuck(cut)).toBe(1);
    expect(await store.purgeSends(cut)).toBe(2);
    expect(await store.findSend(`fresh:${userId}`)).not.toBeNull();
    expect(await store.countStuck(cut)).toBe(0);
  });

  it("a reclaimed retry restarts createdAt, so it is not counted stuck while in flight", async () => {
    const userId = await makeUser();
    const key = `reclaim-clock:${userId}`;
    await adapter.create({
      model: "nudgeSend",
      data: {
        ...newSend(userId, key, { status: "failed" }),
        retryable: true,
        attempts: 1,
        createdAt: new Date("2002-01-01T00:00:00Z"),
      },
    });
    expect(await store.claimSend(newSend(userId, key))).toBe("claimed");
    expect(await store.countStuck(new Date("2002-01-02T00:00:00Z"))).toBe(0);
  });
});

describe("batched reads", () => {
  it("getUsers, findSends and unsubscribedScopes read more than 500 ids in chunks, and skip unknown ones", async () => {
    const ids = await Promise.all(Array.from({ length: 501 }, () => makeUser()));
    const users = await store.getUsers([...ids, "missing"]);
    expect(users.size).toBe(501);
    expect(users.get(ids[500])).toMatchObject({ id: ids[500], banned: null, role: null });
    const keys = [`batch:${ids[0]}`, `batch:${ids[500]}`];
    for (const [i, key] of keys.entries()) await store.claimSend(newSend(ids[i * 500], key));
    const sends = await store.findSends([...keys, "batch:missing"]);
    expect([...sends.keys()].sort()).toEqual([...keys].sort());
    expect(sends.get(keys[1])).toMatchObject({ userId: ids[500], status: "claimed" });
    await store.unsubscribe(ids[0], "all");
    await store.unsubscribe(ids[0], "a");
    await store.unsubscribe(ids[500], "suppressed");
    const scopes = await store.unsubscribedScopes(ids);
    expect(scopes.get(ids[0])).toEqual(new Set(["all", "a"]));
    expect(scopes.get(ids[500])).toEqual(new Set(["suppressed"]));
    expect(scopes.has(ids[1])).toBe(false);
    expect(await store.getUsers([])).toEqual(new Map());
  });

  it("sendsSince returns what may have left: sent, dry_run, claimed and failed for good, not a retryable failure", async () => {
    const [u1, u2, other] = [await makeUser(), await makeUser(), await makeUser()];
    const before = new Date(Date.now() - 60_000);
    const add = async (userId: string, name: string, patch: Partial<NewSend>, finish?: SendPatch) => {
      const key = `ss:${name}:${userId}`;
      await store.claimSend(newSend(userId, key, { sequence: "ss", ...patch }));
      if (finish) await store.finishSend(key, finish);
      return key;
    };
    const kept = [
      await add(u1, "sent", {}, { status: "sent", sentAt: new Date() }),
      await add(u1, "claimed", {}),
      await add(u1, "failed-final", {}, { status: "failed", retryable: false, error: "timed out" }),
      await add(u2, "sent", { step: "2d" }, { status: "sent", sentAt: new Date() }),
    ];
    await add(u1, "failed-retry", {}, { status: "failed", retryable: true, error: "503" });
    await add(u1, "other-seq", { sequence: "zz" }, { status: "sent", sentAt: new Date() });
    await add(u1, "dry", { mode: "dry_run" }, { status: "dry_run" });
    await add(other, "sent", {}, { status: "sent", sentAt: new Date() });
    const rows = await store.sendsSince("ss", "live", [u1, u2, "nobody"], before);
    expect(rows.map((r) => r.key).sort()).toEqual(kept.sort());
    expect(await store.sendsSince("ss", "dry_run", [u1], before)).toMatchObject([{ key: `ss:dry:${u1}` }]);
    expect(await store.sendsSince("ss", "live", [u1, u2], new Date(Date.now() + 60_000))).toEqual([]);
  });

  it("findActivities reads more than 500 keys, a person's and an organization's, and leaves out missing ones", async () => {
    const at = new Date("2026-03-01T00:00:00Z");
    const userId = await makeUser();
    await store.upsertActivity(userId, "fa", at);
    for (let i = 0; i < 501; i += 100)
      await Promise.all(
        Array.from({ length: Math.min(100, 501 - i) }, (_, j) =>
          store.upsertActivity({ organizationId: `fa-org-${i + j}` }, "fa", at),
        ),
      );
    const keys = Array.from({ length: 501 }, (_, i) => activityKey({ organizationId: `fa-org-${i}` }, "fa"));
    const found = await store.findActivities([activityKey(userId, "fa"), ...keys, activityKey(userId, "missing")]);
    expect(found.size).toBe(502);
    expect(found.get(activityKey(userId, "fa"))).toMatchObject({ userId, event: "fa", count: 1 });
    expect(found.get(keys[500])).toMatchObject({ organizationId: "fa-org-500" });
    expect(new Date(found.get(keys[500])?.lastAt as Date).getTime()).toBe(at.getTime());
    expect(await store.findActivities([])).toEqual(new Map());
  });

  it("sendsSince and countMarketingSentSince page past 500 rows of one user with their conditions on every page", async () => {
    const userId = await makeUser();
    const since = new Date(Date.now() - 3_600_000);
    const row = (i: number, sequence: string) => ({
      // Matching and other rows interleave in key order, so every page mixes them.
      key: `kp:${String(i).padStart(4, "0")}:${sequence}:${userId}`,
      userId,
      sequence,
      step: "1d",
      anchor: new Date("2026-01-01T00:00:00Z"),
      mode: "live",
      category: "marketing",
      status: "sent",
      retryable: true,
      to: "x@example.com",
      subject: "s",
      attempts: 1,
      createdAt: new Date(),
      sentAt: new Date(),
    });
    for (let i = 0; i < 620; i += 100)
      await Promise.all(
        Array.from({ length: Math.min(100, 620 - i) }, (_, j) =>
          adapter.create({ model: "nudgeSend", data: row(i + j, (i + j) % 6 === 5 ? "kp-other" : "kp") }),
        ),
      );
    const rows = await store.sendsSince("kp", "live", [userId], since);
    expect(rows.length).toBe(620 - 103);
    expect(new Set(rows.map((r) => r.key)).size).toBe(rows.length);
    expect(rows.every((r) => r.sequence === "kp")).toBe(true);
    expect((await store.countMarketingSentSince([userId], since)).get(userId)).toBe(620);
  });
});

describe("users", () => {
  it("getUser and listUsersCreated map banned and role to null without the admin plugin", async () => {
    const createdAt = new Date("2020-03-01T00:00:00Z");
    const id = await makeUser(createdAt);
    const user = await store.getUser(id);
    expect(user).toMatchObject({ id, createdAt, emailVerified: false, banned: null, role: null });
    expect(user?.email).toMatch(/@example\.com$/);
    const second = await makeUser(createdAt);
    const window = [new Date("2020-02-01"), new Date("2020-04-01")] as const;
    const first = await store.listUsersCreated(...window, null, 1);
    const next = await store.listUsersCreated(...window, first[0].id, 1);
    expect([...first, ...next].map((u) => u.id).sort()).toEqual([id, second].sort());
    expect(await store.listUsersCreated(...window, next[0].id, 1)).toEqual([]);
    expect(await store.getUser("missing")).toBeNull();
  });
});
