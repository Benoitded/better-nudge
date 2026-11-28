import { afterAll, describe, expect, it, vi } from "vitest";
import { last, on, sequence, step } from "../src/define";
import { type Evaluated, evaluate, resolveOptions, sendKey } from "../src/engine/evaluate";
import { planNudges } from "../src/engine/run";
import { createStore, type NewSend } from "../src/store";
import type { Category, NudgeOptions, SequenceDef } from "../src/types";
import { makePgAuth } from "./helpers/pgAuth";

const NOW = new Date("2026-06-01T12:00:00.000Z");
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const ago = (ms: number) => new Date(NOW.getTime() - ms);

const tpl = () => ({ subject: "s", text: "t" });
const mk = (after: `${number}d`, category: Category = "marketing") => step(after, { template: tpl, category });

const welcome = sequence("welcome", { start: on("signup"), steps: [mk("5d"), mk("10d")], stopWhen: on("search") });
const paused = sequence("paused", { start: last("search"), steps: [mk("10d")] });
const receipt = sequence("receipt", { start: on("signup"), steps: [mk("5d", "transactional")] });

const base: NudgeOptions = { secret: "s", from: "test@example.com", send: async () => {}, sequences: [welcome] };
const h = await makePgAuth(base, { user: { additionalFields: { banned: { type: "boolean", required: false } } } });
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
      emailVerified: false,
      createdAt,
      updatedAt: createdAt,
      ...extra,
    },
  });
  return user.id;
}

const opts = (sequences: SequenceDef[]) => resolveOptions({ ...base, sequences }, "http://localhost:3000");

/** The plan at NOW for these sequences, restricted to the given users. */
async function plan(sequences: SequenceDef[], ...userIds: string[]) {
  const rows = await planNudges(store, opts(sequences), NOW);
  return rows.filter((r) => userIds.includes(r.userId)).map(({ sequence, step, skip }) => ({ sequence, step, skip }));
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
  step: 0,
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
    expect(e.key).toBe(`dry_run:welcome:0:${id}:${Math.floor(createdAt.getTime() / 1000)}`);
    expect(e.key).toBe(sendKey("dry_run", "welcome", 0, id, createdAt));
    const rows = (await planNudges(store, opts([welcome]), NOW)).filter((r) => r.userId === id);
    expect(rows).toEqual([
      {
        sequence: "welcome",
        step: 0,
        userId: id,
        email: e.user?.email,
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
    expect(await plan([welcome], after)).toEqual([{ sequence: "welcome", step: 0, skip: "stopped" }]);
    expect(await plan([welcome], before)).toEqual([{ sequence: "welcome", step: 0, skip: null }]);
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
      { sequence: "welcome", step: 0, skip: "unsubscribed" },
      { sequence: "receipt", step: 0, skip: null },
    ]);
  });

  it('budget: welcome and paused both due, dailyBudget 1, one marketing sent in last 24h → both "budget"', async () => {
    const id = await makeUser(ago(5 * DAY));
    await store.upsertActivity(id, "search", ago(10 * DAY));
    expect(await plan([welcome, paused], id)).toEqual([
      { sequence: "welcome", step: 0, skip: null },
      { sequence: "paused", step: 0, skip: null },
    ]);
    await store.claimSend(sendRow(id, `sent:${id}`));
    await store.finishSend(`sent:${id}`, { status: "sent", sentAt: ago(HOUR) });
    expect(await plan([welcome, paused], id)).toEqual([
      { sequence: "welcome", step: 0, skip: "budget" },
      { sequence: "paused", step: 0, skip: "budget" },
    ]);
  });

  it('stillEligible false → "not_eligible"; banned user → "no_recipient"', async () => {
    const stillEligible = vi.fn(() => false);
    const eligible = sequence("eligible", { start: on("signup"), steps: [mk("5d")], stillEligible });
    const id = await makeUser(ago(5 * DAY));
    expect(await plan([eligible], id)).toEqual([{ sequence: "eligible", step: 0, skip: "not_eligible" }]);
    expect(stillEligible).toHaveBeenCalledWith(
      expect.objectContaining({ userId: id, user: expect.objectContaining({ id }) }),
    );

    // A cheaper check failing first means stillEligible is never called.
    const unsub = await makeUser(ago(5 * DAY));
    await store.unsubscribe(unsub, "eligible");
    stillEligible.mockClear();
    expect(await plan([eligible], unsub)).toEqual([{ sequence: "eligible", step: 0, skip: "unsubscribed" }]);
    expect(stillEligible).not.toHaveBeenCalledWith(expect.objectContaining({ userId: unsub }));

    const banned = await makeUser(ago(5 * DAY), { banned: true });
    expect(await plan([welcome], banned)).toEqual([{ sequence: "welcome", step: 0, skip: "no_recipient" }]);
  });

  it('existing send row with same key → "already_sent", unless it failed retryably with attempts left', async () => {
    const createdAt = ago(5 * DAY);
    const id = await makeUser(createdAt);
    const key = sendKey("dry_run", "welcome", 0, id, createdAt);
    await store.claimSend(sendRow(id, key, { sequence: "welcome", mode: "dry_run" }));
    await store.finishSend(key, { status: "failed", retryable: true, error: "boom" });
    expect(await plan([welcome], id)).toEqual([{ sequence: "welcome", step: 0, skip: null }]);
    await store.finishSend(key, { status: "failed", retryable: false, error: "send timed out" });
    expect(await plan([welcome], id)).toEqual([{ sequence: "welcome", step: 0, skip: "already_sent" }]);
  });

  it("mode off (setMode) → nothing planned for that sequence; live in the admin wins over the config", async () => {
    const muted = sequence("muted", { start: on("signup"), steps: [mk("5d")] });
    const id = await makeUser(ago(5 * DAY));
    await store.setMode("muted", "live", "admin");
    const [e] = await evaluated(muted, id);
    expect(e.mode).toBe("live");
    expect(e.key.startsWith("live:muted:0:")).toBe(true);
    await store.setMode("muted", "off", "admin");
    expect(await plan([muted, receipt], id)).toEqual([{ sequence: "receipt", step: 0, skip: null }]);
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
        { sequence: "custom", step: 0, skip: "unstable_anchor" },
        { sequence: "custom", step: 0, skip: "unstable_anchor" },
        { sequence: "custom", step: 0, skip: null },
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

  it("planNudges writes nothing: every table keeps its row count", async () => {
    const id = await makeUser(ago(5 * DAY));
    await store.upsertActivity(id, "search", ago(10 * DAY));
    const models = ["user", "nudgeActivity", "nudgeSend", "nudgeSetting", "nudgeUnsubscribe"];
    const counts = () => Promise.all(models.map((model) => h.adapter.count({ model })));
    const before = await counts();
    expect((await planNudges(store, opts([welcome, paused, receipt]), NOW)).length).toBeGreaterThan(0);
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
    const rows = (await planNudges(store, opts([receipt]), NOW)).filter((r) => wanted.has(r.userId));
    expect(rows).toHaveLength(1200);
    expect(new Set(rows.map((r) => r.userId)).size).toBe(1200);
  });
});
