import type { DBAdapter } from "better-auth/types";
import { afterAll, describe, expect, it, vi } from "vitest";
import { last, on, sequence, step } from "../src/define";
import { type Evaluated, evaluate, inSendWindow, resolveOptions, sendKey } from "../src/engine/evaluate";
import { planNudges } from "../src/engine/run";
import { createStore, type NewSend } from "../src/store";
import type { Candidate, Category, NudgeOptions, SequenceDef } from "../src/types";
import { makeAuth } from "./helpers/makeAuth";

const NOW = new Date("2026-06-01T12:00:00.000Z");
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const ago = (ms: number) => new Date(NOW.getTime() - ms);

const tpl = () => ({ subject: "s", text: "t" });
const mk = (after: `${number}d`, category: Category = "marketing") =>
  step(after, { id: after, template: tpl, category });

const welcome = sequence("welcome", { start: on("signup"), steps: [mk("5d"), mk("10d")], stopWhen: on("search") });
const paused = sequence("paused", { start: last("search"), steps: [mk("10d")] });
const receipt = sequence("receipt", { start: on("signup"), steps: [mk("5d", "transactional")] });

const base: NudgeOptions = {
  secret: "test-nudge-secret-test-nudge-secret",
  from: "test@example.com",
  send: async () => {},
  canReceive: () => true,
  sequences: [welcome],
};
const h = await makeAuth(base, { user: { additionalFields: { banned: { type: "boolean", required: false } } } });
afterAll(() => h.close());
const store = createStore(h.adapter);

let n = 0;
async function makeUser(createdAt: Date, extra: Record<string, unknown> = {}): Promise<string> {
  n++;
  const user = await h.adapter.create<{ id: string }>({
    model: "user",
    data: {
      name: `u${n}`,
      email: `u${n}@example.com`,
      emailVerified: true,
      createdAt,
      updatedAt: createdAt,
      ...extra,
    },
  });
  return user.id;
}

const opts = (sequences: SequenceDef[], extra: Partial<NudgeOptions> = {}) =>
  resolveOptions({ ...base, sequences, ...extra }, "http://localhost:3000");

/** Every evaluated row at NOW for these sequences, in config order, restricted to the given users. */
async function plan(sequences: SequenceDef[], ...userIds: string[]) {
  const out: Array<{ sequence: string; step: string; skip: string | null }> = [];
  for (const seq of sequences)
    for await (const e of evaluate(store, opts(sequences), seq, NOW))
      if (userIds.includes(e.candidate.userId))
        out.push({ sequence: seq.id, step: seq.steps[e.stepIndex].id, skip: e.skip });
  return out;
}

/** The skip of each given user in one evaluation of a sequence (signup candidates come in id order). */
async function skipsBy(extra: Partial<NudgeOptions>, now: Date, seq: SequenceDef, ...userIds: string[]) {
  const out: Record<string, string | null> = {};
  for await (const e of evaluate(store, opts([seq], extra), seq, now))
    if (userIds.includes(e.candidate.userId)) out[e.candidate.userId] = e.skip;
  return out;
}

async function evaluated(seq: SequenceDef, userId: string): Promise<Evaluated[]> {
  const out: Evaluated[] = [];
  for await (const e of evaluate(store, opts([seq]), seq, NOW)) if (e.candidate.userId === userId) out.push(e);
  return out;
}

const sendRow = (userId: string, key: string, patch: Partial<NewSend> = {}): NewSend => ({
  key,
  userId,
  sequence: "other",
  step: "5d",
  anchor: NOW,
  mode: "live",
  category: "marketing",
  status: "claimed",
  to: "x@example.com",
  subject: "s",
  ...patch,
});

describe("evaluate and planNudges", () => {
  it("user signed up 5 days ago is planned for step 0 of welcome, skip null", async () => {
    const createdAt = ago(5 * DAY);
    const id = await makeUser(createdAt);
    const [e, ...rest] = await evaluated(welcome, id);
    expect(rest).toEqual([]);
    expect(e).toMatchObject({ stepIndex: 0, mode: "dry_run", skip: null, candidate: { userId: id, data: {} } });
    expect(e.dueAt).toEqual(NOW);
    expect(e.user?.id).toBe(id);
    expect(e.key).toBe(`dry_run:welcome:5d:${id}:${Math.floor(createdAt.getTime() / 1000)}`);
    expect(e.key).toBe(sendKey("dry_run", "welcome", "5d", id, createdAt));
    const rows = (await planNudges(store, opts([welcome]), NOW)).rows.filter((r) => r.userId === id);
    expect(rows).toEqual([
      {
        sequence: "welcome",
        mode: "dry_run",
        step: "5d",
        userId: id,
        email: e.user?.email,
        organizationId: null,
        organizationName: null,
        anchor: createdAt.toISOString(),
        dueAt: NOW.toISOString(),
        skip: null,
      },
    ]);
  });

  it("user signed up 180 days ago is not planned (first deploy)", async () => {
    const id = await makeUser(ago(180 * DAY));
    expect(await plan([welcome], id)).toEqual([]);
  });

  it('stopWhen: search tracked after signup → skip "stopped"; tracked before signup → skip null', async () => {
    const after = await makeUser(ago(5 * DAY));
    await store.upsertActivity(after, "search", ago(4 * DAY));
    const before = await makeUser(ago(5 * DAY));
    await store.upsertActivity(before, "search", ago(6 * DAY));
    expect(await plan([welcome], after)).toEqual([{ sequence: "welcome", step: "5d", skip: "stopped" }]);
    expect(await plan([welcome], before)).toEqual([{ sequence: "welcome", step: "5d", skip: null }]);
  });

  it('last("search"): tracking again moves the anchor, previous due step disappears', async () => {
    const id = await makeUser(ago(30 * DAY));
    await store.upsertActivity(id, "search", ago(10 * DAY), { city: "Suresnes" });
    const [e] = await evaluated(paused, id);
    expect(e).toMatchObject({ stepIndex: 0, skip: null, candidate: { data: { city: "Suresnes" } } });
    await store.upsertActivity(id, "search", ago(DAY));
    expect(await plan([paused], id)).toEqual([]);
  });

  it('unsubscribed all → marketing step skipped "unsubscribed"; transactional step skip null', async () => {
    const id = await makeUser(ago(5 * DAY));
    await store.unsubscribe(id, "all");
    expect(await plan([welcome, receipt], id)).toEqual([
      { sequence: "welcome", step: "5d", skip: "unsubscribed" },
      { sequence: "receipt", step: "5d", skip: null },
    ]);
  });

  it('budget: welcome and paused both due, dailyBudget 1, one marketing sent in last 24h → both "budget"', async () => {
    const id = await makeUser(ago(5 * DAY));
    await store.upsertActivity(id, "search", ago(10 * DAY));
    expect(await plan([welcome, paused], id)).toEqual([
      { sequence: "welcome", step: "5d", skip: null },
      { sequence: "paused", step: "10d", skip: null },
    ]);
    await store.claimSend(sendRow(id, `sent:${id}`));
    await store.finishSend(`sent:${id}`, { status: "sent", sentAt: ago(HOUR) });
    expect(await plan([welcome, paused], id)).toEqual([
      { sequence: "welcome", step: "5d", skip: "budget" },
      { sequence: "paused", step: "10d", skip: "budget" },
    ]);
  });

  it('an unverified address skips marketing "unverified", not transactional, unless sendToUnverified', async () => {
    const id = await makeUser(ago(5 * DAY), { emailVerified: false });
    expect(await skipsBy({}, NOW, welcome, id)).toEqual({ [id]: "unverified" });
    expect(await skipsBy({}, NOW, receipt, id)).toEqual({ [id]: null });
    expect(await skipsBy({ sendToUnverified: true }, NOW, welcome, id)).toEqual({ [id]: null });
  });

  it('stillEligible false → "not_eligible"; banned user → "no_recipient"', async () => {
    const stillEligible = vi.fn(() => false);
    const eligible = sequence("eligible", { start: on("signup"), steps: [mk("5d")], stillEligible });
    const id = await makeUser(ago(5 * DAY));
    expect(await plan([eligible], id)).toEqual([{ sequence: "eligible", step: "5d", skip: "not_eligible" }]);
    expect(stillEligible).toHaveBeenCalledWith(
      expect.objectContaining({ userId: id, user: expect.objectContaining({ id }) }),
    );

    // A cheaper check failing first means stillEligible is never called.
    const unsub = await makeUser(ago(5 * DAY));
    await store.unsubscribe(unsub, "eligible");
    stillEligible.mockClear();
    expect(await plan([eligible], unsub)).toEqual([{ sequence: "eligible", step: "5d", skip: "unsubscribed" }]);
    expect(stillEligible).not.toHaveBeenCalledWith(expect.objectContaining({ userId: unsub }));

    const banned = await makeUser(ago(5 * DAY), { banned: true });
    expect(await plan([welcome], banned)).toEqual([{ sequence: "welcome", step: "5d", skip: "no_recipient" }]);
  });

  it('existing send row with same key → "already_sent", unless it failed retryably with attempts left', async () => {
    const createdAt = ago(5 * DAY);
    const id = await makeUser(createdAt);
    const key = sendKey("dry_run", "welcome", "5d", id, createdAt);
    await store.claimSend(sendRow(id, key, { sequence: "welcome", mode: "dry_run" }));
    await store.finishSend(key, { status: "failed", retryable: true, error: "boom" });
    expect(await plan([welcome], id)).toEqual([{ sequence: "welcome", step: "5d", skip: null }]);
    await store.finishSend(key, { status: "failed", retryable: false, error: "send timed out" });
    expect(await plan([welcome], id)).toEqual([{ sequence: "welcome", step: "5d", skip: "already_sent" }]);
  });

  it("mode off (setMode) → nothing planned for that sequence; live in the admin wins over the config", async () => {
    const muted = sequence("muted", { start: on("signup"), steps: [mk("5d")] });
    const id = await makeUser(ago(5 * DAY));
    await store.setMode("muted", "live", "admin");
    const [e] = await evaluated(muted, id);
    expect(e.mode).toBe("live");
    expect(e.key.startsWith("live:muted:5d:")).toBe(true);
    await store.setMode("muted", "off", "admin");
    expect(await plan([muted, receipt], id)).toEqual([{ sequence: "receipt", step: "5d", skip: null }]);
  });

  it('candidates() returning anchor = now → "unstable_anchor" and one console.warn', async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const a = await makeUser(ago(DAY));
      const b = await makeUser(ago(DAY));
      const c = await makeUser(ago(DAY));
      const custom = sequence("custom", {
        candidates: async () => [
          { userId: a, anchor: NOW },
          { userId: b, anchor: new Date(NOW.getTime() + HOUR) },
          { userId: c, anchor: ago(5 * DAY), data: { x: 1 } },
        ],
        steps: [mk("5d")],
      });
      expect(await plan([custom], a, b, c)).toEqual([
        { sequence: "custom", step: "5d", skip: "unstable_anchor" },
        { sequence: "custom", step: "5d", skip: "unstable_anchor" },
        { sequence: "custom", step: "5d", skip: null },
      ]);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalledWith(
        "[better-nudge] sequence custom: candidates() returned an anchor in the future or within 1s of now; anchors must be stable",
      );
      const [e] = await evaluated(custom, c);
      expect(e.candidate.data).toEqual({ x: 1 });
    } finally {
      warn.mockRestore();
    }
  });

  it('candidates(): a string anchor is coerced, a garbage anchor or a non-string userId is skipped "error"', async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const a = await makeUser(ago(DAY));
      const b = await makeUser(ago(DAY));
      const rows = [
        { userId: a, anchor: ago(5 * DAY).toISOString() },
        { userId: b, anchor: "not a date" },
        { userId: 42, anchor: ago(5 * DAY) },
      ] as unknown as Candidate[];
      const custom = sequence("custom-rows", { candidates: async () => rows, steps: [mk("5d")] });
      const out: Array<{ userId: string; skip: string | null }> = [];
      for await (const e of evaluate(store, opts([custom]), custom, NOW))
        out.push({ userId: e.candidate.userId, skip: e.skip });
      expect(out).toEqual([
        { userId: a, skip: null },
        { userId: b, skip: "error" },
        { userId: "42", skip: "error" },
      ]);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalledWith(
        "[better-nudge] sequence custom-rows: candidates() returned an invalid row (userId must be a string, anchor a valid date, ref 1 to 128 printable ASCII characters)",
      );
    } finally {
      warn.mockRestore();
    }
  });

  it("planNudges counts each outcome per sequence, lists only rows due, and reports a failing sequence", async () => {
    const id = await makeUser(ago(5 * DAY));
    await store.unsubscribe(id, "all");
    const other = await makeUser(ago(5 * DAY));
    const broken = sequence("broken", {
      candidates: async () => {
        throw new Error("crm down\nat line 2");
      },
      steps: [mk("5d")],
    });
    const onlyThese = sequence("only", {
      candidates: async () => [id, other].map((userId) => ({ userId, anchor: ago(5 * DAY) })),
      steps: [mk("5d")],
      mode: "live",
    });
    const p = await planNudges(store, opts([broken, onlyThese]), NOW);
    expect(p.errors).toEqual({ broken: "crm down" });
    expect(p.counts).toEqual({ broken: {}, only: { unsubscribed: 1, due: 1 } });
    expect(p.rows).toMatchObject([{ sequence: "only", mode: "live", userId: other, skip: null }]);
    expect(p.truncated).toBe(false);
  });

  it("a transactional step escapes the daily budget", async () => {
    const id = await makeUser(ago(5 * DAY));
    await store.claimSend(sendRow(id, `budget-tx:${id}`));
    await store.finishSend(`budget-tx:${id}`, { status: "sent", sentAt: ago(HOUR) });
    expect(await plan([welcome, receipt], id)).toEqual([
      { sequence: "welcome", step: "5d", skip: "budget" },
      { sequence: "receipt", step: "5d", skip: null },
    ]);
  });

  it("planNudges writes nothing: every table keeps its row count", async () => {
    const id = await makeUser(ago(5 * DAY));
    await store.upsertActivity(id, "search", ago(10 * DAY));
    const models = ["user", "nudgeActivity", "nudgeSend", "nudgeSetting", "nudgeUnsubscribe"];
    const counts = () => Promise.all(models.map((model) => h.adapter.count({ model })));
    const before = await counts();
    expect((await planNudges(store, opts([welcome, paused, receipt]), NOW)).rows.length).toBeGreaterThan(0);
    expect(await counts()).toEqual(before);
  });

  it("1200 users in window → 1200 rows planned", { timeout: 120_000 }, async () => {
    const ids: string[] = [];
    for (let chunk = 0; chunk < 1200; chunk += 100) {
      ids.push(
        ...(await Promise.all(Array.from({ length: 100 }, (_, i) => makeUser(ago(5 * DAY + (chunk + i) * 1000))))),
      );
    }
    const wanted = new Set(ids);
    const rows = [];
    for await (const e of evaluate(store, opts([receipt]), receipt, NOW))
      if (wanted.has(e.candidate.userId)) rows.push(e);
    expect(rows).toHaveLength(1200);
    expect(rows.every((e) => e.skip === null)).toBe(true);
    expect(new Set(rows.map((e) => e.candidate.userId)).size).toBe(1200);

    // The plan lists the first 500 due and counts all of them.
    const p = await planNudges(store, opts([receipt]), NOW);
    expect(p.rows).toHaveLength(500);
    expect(p.truncated).toBe(true);
    expect(p.counts.receipt.due).toBeGreaterThanOrEqual(1200);
  });

  it("500 already-sent candidates cost a bounded number of reads", { timeout: 120_000 }, async () => {
    const pg = await makeAuth(base);
    try {
      const createdAt = ago(5 * DAY);
      const ids: string[] = [];
      for (let chunk = 0; chunk < 500; chunk += 100)
        ids.push(
          ...(await Promise.all(
            Array.from({ length: 100 }, async (_, i) => {
              const u = await pg.adapter.create<{ id: string }>({
                model: "user",
                data: {
                  name: "x",
                  email: `b${chunk + i}@example.com`,
                  emailVerified: false,
                  createdAt,
                  updatedAt: createdAt,
                },
              });
              await pg.adapter.create({
                model: "nudgeSend",
                data: {
                  ...sendRow(u.id, sendKey("dry_run", "receipt", "5d", u.id, createdAt), { sequence: "receipt" }),
                  status: "sent",
                  retryable: true,
                  attempts: 1,
                  createdAt: ago(DAY),
                },
              });
              return u.id;
            }),
          )),
        );
      const counts = { findOne: 0, findMany: 0 };
      const counting = new Proxy(pg.adapter, {
        get(target, prop, receiver) {
          const value = Reflect.get(target, prop, receiver);
          if (prop !== "findOne" && prop !== "findMany") return value;
          return (...args: unknown[]) => {
            counts[prop]++;
            return (value as (...a: unknown[]) => unknown).apply(target, args);
          };
        },
      }) as DBAdapter;
      const skips: Array<string | null> = [];
      for await (const e of evaluate(createStore(counting), opts([receipt]), receipt, NOW)) skips.push(e.skip);
      expect(skips).toHaveLength(500);
      expect(skips.every((s) => s === "already_sent")).toBe(true);
      expect(counts.findOne).toBe(0);
      expect(counts.findMany).toBeLessThanOrEqual(8);
    } finally {
      await pg.close();
    }
  });

  it("120 due candidates are checked on a few batched reads, not on reads per row", { timeout: 120_000 }, async () => {
    const pg = await makeAuth(base);
    try {
      const st = createStore(pg.adapter);
      for (let i = 0; i < 120; i++) {
        const u = await pg.adapter.create<{ id: string }>({
          model: "user",
          data: { name: "x", email: `r${i}@example.com`, emailVerified: true, createdAt: NOW, updatedAt: NOW },
        });
        await st.upsertActivity(u.id, "search", ago(10 * DAY));
        // A third stopped, a third unsubscribed: every check has something to read.
        if (i % 3 === 0) await st.upsertActivity(u.id, "found", ago(HOUR));
        if (i % 3 === 1) await st.unsubscribe(u.id, "all");
      }
      const calls: Record<string, number> = {};
      const counting = new Proxy(pg.adapter, {
        get(target, prop, receiver) {
          const value = Reflect.get(target, prop, receiver);
          if (typeof value !== "function") return value;
          return (...args: unknown[]) => {
            calls[String(prop)] = (calls[String(prop)] ?? 0) + 1;
            return (value as (...a: unknown[]) => unknown).apply(target, args);
          };
        },
      }) as DBAdapter;
      const seq = sequence("batched", { start: last("search"), steps: [mk("10d")], stopWhen: on("found") });
      const skips: Record<string, number> = {};
      for await (const e of evaluate(createStore(counting), opts([seq]), seq, NOW))
        skips[e.skip ?? "due"] = (skips[e.skip ?? "due"] ?? 0) + 1;
      expect(skips).toEqual({ due: 40, stopped: 40, unsubscribed: 40 });
      // getModes, the scan, one findSends, then three chunks of 50 at most: five reads for the checks and three to
      // read the rows that passed again.
      expect(calls).toEqual({ findMany: 1 + 1 + 1 + 3 * 5 + 3 * 3 });
    } finally {
      await pg.close();
    }
  });

  it('canReceive false skips "not_eligible", a throw skips "error"', async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const refused = await makeUser(ago(5 * DAY));
      const thrower = await makeUser(ago(5 * DAY));
      const fine = await makeUser(ago(5 * DAY));
      const canReceive = vi.fn((user: { id: string }) => {
        if (user.id === thrower) throw new Error("crm down");
        return user.id !== refused;
      });
      const out = await skipsBy({ canReceive }, NOW, receipt, refused, thrower, fine);
      expect(out).toEqual({ [refused]: "not_eligible", [thrower]: "error", [fine]: null });
      expect(canReceive).toHaveBeenCalledWith(expect.objectContaining({ id: fine }), {
        sequence: "receipt",
        category: "transactional",
      });
      expect(error).toHaveBeenCalledTimes(1);
    } finally {
      error.mockRestore();
    }
  });

  it('suppressed blocks transactional, "all" blocks marketing only', async () => {
    const a = await makeUser(ago(5 * DAY));
    await store.unsubscribe(a, "all");
    const b = await makeUser(ago(5 * DAY));
    await store.unsubscribe(b, "suppressed");
    expect(await plan([welcome, receipt], a)).toEqual([
      { sequence: "welcome", step: "5d", skip: "unsubscribed" },
      { sequence: "receipt", step: "5d", skip: null },
    ]);
    expect(await plan([welcome, receipt], b)).toEqual([
      { sequence: "welcome", step: "5d", skip: "suppressed" },
      { sequence: "receipt", step: "5d", skip: "suppressed" },
    ]);
  });

  it("a window can wrap midnight", () => {
    expect(inSendWindow({ from: 22, to: 6 }, 23)).toBe(true);
    expect(inSendWindow({ from: 22, to: 6 }, 5)).toBe(true);
    expect(inSendWindow({ from: 22, to: 6 }, 6)).toBe(false);
    expect(inSendWindow({ from: 22, to: 6 }, 12)).toBe(false);
    expect(inSendWindow({ from: 9, to: 20 }, 9)).toBe(true);
    expect(inSendWindow({ from: 9, to: 20 }, 20)).toBe(false);
  });

  it("the local hour does not depend on the server's default locale", async () => {
    // Every formatter built without a locale gets fr-FR, whose hours read "06 h": what a server with LANG=fr_FR sees.
    class French extends Intl.DateTimeFormat {
      constructor(locale?: string | string[], options?: Intl.DateTimeFormatOptions) {
        super(locale ?? "fr-FR", options);
      }
    }
    expect(new French(undefined, { hour: "numeric", hourCycle: "h23", timeZone: "UTC" }).format(NOW)).not.toMatch(
      /^\d+$/,
    );
    const at = new Date("2026-11-28T08:30:00.000Z"); // 09:30 in Paris
    const id = await makeUser(new Date(at.getTime() - 5 * DAY));
    vi.stubGlobal("Intl", { ...Intl, DateTimeFormat: French });
    try {
      const sendWindow = { from: 9, to: 20, defaultTimeZone: "Europe/Paris" };
      expect(await skipsBy({ sendWindow }, at, receipt, id)).toEqual({ [id]: null });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("an invalid time zone falls back to the default", async () => {
    // 05:30 UTC is 06:30 in Paris (inside 6 to 20) and 00:30 in New York (outside).
    const at = new Date("2026-11-28T05:30:00.000Z");
    const mars = await makeUser(new Date(at.getTime() - 5 * DAY));
    const york = await makeUser(new Date(at.getTime() - 5 * DAY));
    const sendWindow = {
      from: 6,
      to: 20,
      defaultTimeZone: "Europe/Paris",
      timeZone: (u: { id: string }) => (u.id === mars ? "Mars/Olympus" : "America/New_York"),
    };
    expect(await skipsBy({ sendWindow }, at, receipt, mars, york)).toEqual({ [mars]: null, [york]: "outside_hours" });
  });
});
