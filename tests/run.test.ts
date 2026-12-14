import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { last, on, sequence, step } from "../src/define";
import { resolveOptions, sendKey } from "../src/engine/evaluate";
import { runNudges } from "../src/engine/run";
import { nudge } from "../src/plugin";
import { postmark, resend } from "../src/providers";
import { createStore, type Store } from "../src/store";
import type { Category, EmailContent, NudgeOptions, OutgoingEmail, SequenceDef, Template } from "../src/types";
import { verifyUnsubscribe } from "../src/unsubscribe";
import { makeAuth } from "./helpers/makeAuth";

const NOW = new Date("2026-06-01T12:00:00.000Z");
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const ANCHOR = new Date(NOW.getTime() - 5 * DAY);
const later = (ms: number) => new Date(NOW.getTime() + ms);

const base: NudgeOptions = {
  secret: "test-nudge-secret-test-nudge-secret",
  from: "test@example.com",
  send: async () => {},
  canReceive: () => true,
  sequences: [],
};
const h = await makeAuth(base);
afterAll(() => h.close());
const store = createStore(h.adapter);

let n = 0;
async function makeUser(): Promise<string> {
  n++;
  const user = await h.adapter.create<{ id: string }>({
    model: "user",
    data: { name: `u${n}`, email: `u${n}@example.com`, emailVerified: true, createdAt: ANCHOR, updatedAt: ANCHOR },
  });
  return user.id;
}
const emailOf = async (id: string) => (await store.getUser(id))?.email;

const tpl: Template = () => ({ subject: "Hello", text: "Body" });

/** A one-step sequence (due at NOW) whose candidates are exactly these users, anchored 5 days before NOW. */
function seqFor(
  id: string,
  users: string[],
  o: { mode?: SequenceDef["mode"]; category?: Category; template?: Template } = {},
): SequenceDef {
  return sequence(id, {
    candidates: async () => users.map((userId) => ({ userId, anchor: ANCHOR })),
    steps: [step("5d", { id: "5d", template: o.template ?? tpl, category: o.category })],
    mode: o.mode ?? "live",
  });
}

const liveKey = (seq: string, userId: string) => sendKey("live", seq, "5d", userId, ANCHOR);

type Send = NudgeOptions["send"];
const okSend = () => vi.fn<Send>(async () => ({ id: "re_1" }));

/** Moves the engine's monotonic clock (`performance.now()`) forward by `skew` milliseconds; call restore() after. */
function skewClock() {
  const real = performance.now.bind(performance);
  const state = { skew: 0, restore: () => spy.mockRestore() };
  const spy = vi.spyOn(performance, "now").mockImplementation(() => real() + state.skew);
  return state;
}

function run(sequences: SequenceDef[], send: Send, extra: Partial<NudgeOptions> = {}, now = NOW, st: Store = store) {
  const opts = resolveOptions({ ...base, send, sequences, ...extra }, "http://localhost:3000");
  return runNudges(st, { ...opts, basePath: "/api/auth" }, now);
}

let info: ReturnType<typeof vi.spyOn>;
let error: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  info = vi.spyOn(console, "info").mockImplementation(() => {});
  error = vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  info.mockRestore();
  error.mockRestore();
});

describe("runNudges", () => {
  it("live: sends once, row sent with providerId, report.sent 1, send received idempotencyKey === row.key", async () => {
    const id = await makeUser();
    const template = vi.fn(tpl);
    const send = okSend();
    const off = seqFor("run-live-off", [id], { mode: "off" });
    const report = await run([seqFor("run-live", [id], { template }), off], send);

    expect(send).toHaveBeenCalledTimes(1);
    const key = liveKey("run-live", id);
    const email = send.mock.calls[0][0];
    expect(email).toMatchObject({
      from: "test@example.com",
      to: await emailOf(id),
      subject: "Hello",
      text: "Body",
      idempotencyKey: key,
    });
    expect(await store.findSend(key)).toMatchObject({
      status: "sent",
      providerId: "re_1",
      sentAt: NOW,
      subject: "Hello",
      to: await emailOf(id),
      attempts: 1,
    });
    expect(template.mock.calls[0][0]).toMatchObject({
      user: { id },
      data: {},
      sequence: "run-live",
      step: "5d",
      anchor: ANCHOR,
      appUrl: "http://localhost:3000",
    });
    expect(report).toMatchObject({
      startedAt: NOW.toISOString(),
      tripped: false,
      perSequence: {
        "run-live": { sent: 1, dryRun: 0, failed: 0, skipped: {} },
        "run-live-off": { sent: 0, dryRun: 0, failed: 0, skipped: {} },
      },
    });
    expect(info).toHaveBeenCalledTimes(1);
    expect(JSON.parse(info.mock.calls[0][0] as string)).toEqual({ nudge: "run", ...report });
  });

  it("adding a step before an already-sent one does not resend it", async () => {
    const id = await makeUser();
    const send = okSend();
    const candidates = async () => [{ userId: id, anchor: ANCHOR }];
    const mk = (after: "2d" | "5d" | "10d") => step(after, { id: after, template: tpl });
    const before = sequence("run-insert", { candidates, steps: [mk("5d"), mk("10d")], mode: "live" });
    await run([before], send);
    expect(send).toHaveBeenCalledTimes(1);
    const after = sequence("run-insert", { candidates, steps: [mk("2d"), mk("5d"), mk("10d")], mode: "live" });
    const report = await run([after], send, {}, later(HOUR));
    expect(send).toHaveBeenCalledTimes(1);
    expect(report.perSequence["run-insert"].skipped).toEqual({ already_sent: 1 });
  });

  it("two concurrent runs: one evaluates, the other is locked and sends nothing", async () => {
    const id = await makeUser();
    const send = okSend();
    const seq = seqFor("run-parallel", [id]);
    const [a, b] = await Promise.all([run([seq], send), run([seq], send)]);
    expect([a.locked, b.locked].filter(Boolean)).toHaveLength(1);
    expect(send).toHaveBeenCalledTimes(1);
    const locked = a.locked ? a : b;
    expect(locked).toMatchObject({ locked: true, tripped: false, perSequence: {} });
    expect(locked.stuck).toBeUndefined();
    expect(locked.purged).toBeUndefined();
    // The lock was released: the next run evaluates.
    expect((await run([seq], send, {}, later(HOUR))).locked).toBeUndefined();
  });

  it("two runs past the lock claim each row once: one sends, the other finds it already_sent", async () => {
    const users = [await makeUser(), await makeUser(), await makeUser()];
    const send = okSend();
    const seq = seqFor("run-claim-race", users);
    const spy = vi.spyOn(store, "acquireLock").mockResolvedValue(true);
    try {
      const [a, b] = await Promise.all([run([seq], send, { dailyBudget: 5 }), run([seq], send, { dailyBudget: 5 })]);
      expect(send).toHaveBeenCalledTimes(3);
      expect(new Set(send.mock.calls.map((c) => c[0].to)).size).toBe(3);
      const sent = a.perSequence["run-claim-race"].sent + b.perSequence["run-claim-race"].sent;
      const skipped =
        (a.perSequence["run-claim-race"].skipped.already_sent ?? 0) +
        (b.perSequence["run-claim-race"].skipped.already_sent ?? 0);
      expect([sent, skipped]).toEqual([3, 3]);
    } finally {
      spy.mockRestore();
    }
  });

  it("the lock heartbeat: a run whose rows outlast the stale margin is not taken over", async () => {
    const [a, b] = [await makeUser(), await makeUser()];
    let clock = Date.now();
    const now = vi.spyOn(Date, "now").mockImplementation(() => clock);
    let second: Awaited<ReturnType<typeof run>> | undefined;
    const send = vi.fn<Send>(async () => {
      if (send.mock.calls.length === 1) {
        // The first row takes 99s: the second still starts inside maxRunMs (100s).
        clock += 99_000;
      } else {
        // The second row takes 70s: 169s after the start, past the 160s stale margin, but 70s after the heartbeat.
        clock += 70_000;
        second = await run(
          [seqFor("run-beat-b", [b])],
          okSend(),
          { maxRunMs: 100_000 },
          new Date(NOW.getTime() + 169_000),
        );
      }
      return { id: "re_1" };
    });
    try {
      const first = await run([seqFor("run-beat", [a, b])], send, { maxRunMs: 100_000, dailyBudget: 5 });
      expect(first.perSequence["run-beat"].sent).toBe(2);
      expect(second?.locked).toBe(true);
    } finally {
      now.mockRestore();
    }
  });

  it("the heartbeat is throttled: 1000 skipped rows cause a handful of refreshes", async () => {
    const spy = vi.spyOn(store, "refreshLock");
    const ids = Array.from({ length: 1000 }, (_, i) => `beat-skip-${i}`);
    try {
      const report = await run([seqFor("run-beat-skip", ids)], okSend());
      expect(Object.values(report.perSequence["run-beat-skip"].skipped).reduce((a, b) => a + b, 0)).toBe(1000);
      expect(spy.mock.calls.length).toBeLessThanOrEqual(5);
    } finally {
      spy.mockRestore();
    }
  });

  it("a postmark 503 or a network error fails the row, not retryable, with no second call; a resend 503 is retried", async () => {
    const [a, b, c] = [await makeUser(), await makeUser(), await makeUser()];
    const answer = (status: number) =>
      vi.fn(async () => new Response(JSON.stringify({ Message: "unavailable", message: "unavailable" }), { status }));
    const cases = [
      { id: a, seq: "run-pm-503", f: answer(503), send: (f: typeof fetch) => postmark({ serverToken: "t", fetch: f }) },
      {
        id: b,
        seq: "run-pm-net",
        f: vi.fn(async () => Promise.reject(new TypeError("fetch failed"))),
        send: (f: typeof fetch) => postmark({ serverToken: "t", fetch: f }),
      },
      { id: c, seq: "run-re-503", f: answer(503), send: (f: typeof fetch) => resend({ apiKey: "x", fetch: f }) },
    ];
    for (const x of cases) {
      const seq = seqFor(x.seq, [x.id]);
      const send = x.send(x.f as unknown as typeof fetch);
      await run([seq], send);
      await run([seq], send, {}, later(HOUR));
    }
    expect(await store.findSend(liveKey("run-pm-503", a))).toMatchObject({
      status: "failed",
      retryable: false,
      attempts: 1,
    });
    expect(await store.findSend(liveKey("run-pm-net", b))).toMatchObject({
      status: "failed",
      retryable: false,
      attempts: 1,
    });
    expect(await store.findSend(liveKey("run-re-503", c))).toMatchObject({
      status: "failed",
      retryable: true,
      attempts: 2,
    });
    expect(cases.map((x) => x.f.mock.calls.length)).toEqual([1, 1, 2]);
  });

  it("a stuck count or a purge that fails leaves that report field undefined, not 0", async () => {
    const broken: Store = {
      ...store,
      countStuck: async () => {
        throw new Error("count failed");
      },
      purgeSends: async () => {
        throw new Error("purge failed");
      },
    };
    const report = await run([], okSend(), { retention: "30d" }, NOW, broken);
    expect(report.stuck).toBeUndefined();
    expect(report.purged).toBeUndefined();
    expect(error).toHaveBeenCalledWith("[better-nudge] counting stuck rows failed: count failed");
    expect(error).toHaveBeenCalledWith("[better-nudge] retention purge failed: purge failed");
    const onlyPurge = await run([], okSend(), { retention: "30d" }, NOW, { ...store, purgeSends: broken.purgeSends });
    expect(onlyPurge.stuck).toBeTypeOf("number");
    expect(onlyPurge.purged).toBeUndefined();
  });

  it("a stale lock is taken over, a fresh one is not", async () => {
    const id = await makeUser();
    const send = okSend();
    const lock = (updatedAt: Date) =>
      h.adapter.create({
        model: "nudgeSetting",
        data: { sequence: "$lock", mode: "off", updatedAt, updatedBy: "dead-run" },
      });
    await lock(new Date(NOW.getTime() - 1000 - 60_000 - 1000));
    const report = await run([seqFor("run-stale-lock", [id])], send, { maxRunMs: 1000 });
    expect(report.locked).toBeUndefined();
    expect(send).toHaveBeenCalledTimes(1);

    await lock(new Date(NOW.getTime() - 1000));
    expect((await run([seqFor("run-fresh-lock", [id])], send, { maxRunMs: 1000 })).locked).toBe(true);
    expect(send).toHaveBeenCalledTimes(1);
    await h.adapter.deleteMany({ model: "nudgeSetting", where: [{ field: "sequence", value: "$lock" }] });
  });

  it("a run whose lock was taken over stops at its next heartbeat", async () => {
    const a = await makeUser();
    const b = await makeUser();
    const send = okSend();
    // The first email takes 150 ms; with maxRunMs 1000 the heartbeat comes every 100 ms, before the second email.
    const slow: Template = async () => {
      await new Promise((r) => setTimeout(r, 150));
      return { subject: "Hello", text: "Body" };
    };
    // The lock is lost only after the first email: a heartbeat before it (slow database reads) still holds it.
    const lost: Store = { ...store, refreshLock: async () => send.mock.calls.length === 0 };
    const report = await run(
      [seqFor("run-lock-lost", [a, b], { template: slow, category: "transactional" })],
      send,
      { maxRunMs: 1000 },
      NOW,
      lost,
    );
    expect(send).toHaveBeenCalledTimes(1);
    expect(report.stoppedBy).toBe("lockLost");
    expect(error).toHaveBeenCalledWith("[better-nudge] the run lock was taken over by another run: this run stops");
  });

  it("the lock is released when a sequence throws", async () => {
    const spy = vi.spyOn(store, "listActivity").mockRejectedValueOnce(new Error("db down"));
    try {
      const seq = sequence("run-lock-throws", {
        start: last("run-lock-event"),
        steps: [step("5d", { id: "5d", template: tpl })],
        mode: "live",
      });
      const first = await run([seq], okSend());
      expect(first.perSequence["run-lock-throws"].error).toBe("db down");
      expect((await run([seq], okSend())).locked).toBeUndefined();
    } finally {
      spy.mockRestore();
    }
  });

  it("deadline: past maxRunMs no new candidate starts, stoppedBy deadline", async () => {
    const users = [await makeUser(), await makeUser(), await makeUser()];
    const send = vi.fn<Send>(async () => {
      await new Promise((r) => setTimeout(r, 20));
      return { id: "re_1" };
    });
    const report = await run([seqFor("run-deadline", users)], send, { maxRunMs: 1 });
    expect(report).toMatchObject({ tripped: true, stoppedBy: "deadline" });
    expect(send.mock.calls.length).toBeLessThan(3);
  });

  it("a claimed row older than 2 x sendTimeoutMs + 60s counts as stuck and is never resent", async () => {
    const id = await makeUser();
    await h.adapter.create({
      model: "nudgeSend",
      data: {
        key: liveKey("run-stuck", id),
        userId: id,
        sequence: "run-stuck",
        step: "5d",
        anchor: ANCHOR,
        mode: "live",
        category: "marketing",
        status: "claimed",
        retryable: true,
        to: "x@example.com",
        subject: "",
        attempts: 1,
        createdAt: new Date(NOW.getTime() - 2 * 50 - 60_000 - 1000),
      },
    });
    const send = okSend();
    const report = await run([seqFor("run-stuck", [id])], send, { sendTimeoutMs: 50 });
    expect(report.stuck).toBe(1);
    expect(send).toHaveBeenCalledTimes(0);
    expect(report.perSequence["run-stuck"].skipped).toEqual({ already_sent: 1 });
  });

  it("retention purges rows older than it at the end of a run", async () => {
    const id = await makeUser();
    const row = (key: string, ageDays: number) =>
      h.adapter.create({
        model: "nudgeSend",
        data: {
          key,
          userId: id,
          sequence: "run-retention",
          step: "5d",
          anchor: ANCHOR,
          mode: "live",
          category: "marketing",
          status: "sent",
          retryable: true,
          to: "x@example.com",
          subject: "s",
          attempts: 1,
          createdAt: new Date(NOW.getTime() - ageDays * DAY),
        },
      });
    await row(`old:${id}`, 31);
    await row(`kept:${id}`, 29);
    const report = await run([], okSend(), { retention: "30d" });
    expect(report.purged).toBe(1);
    expect(await store.findSend(`old:${id}`)).toBeNull();
    expect(await store.findSend(`kept:${id}`)).not.toBeNull();
    expect((await run([], okSend())).purged).toBe(0);
  });

  it("retention defaults to 365 days, false keeps everything, and old activity loses its data but not its dates", async () => {
    const id = await makeUser();
    const row = (key: string, ageDays: number) =>
      h.adapter.create({
        model: "nudgeSend",
        data: {
          key,
          userId: id,
          sequence: "run-retention-default",
          step: "5d",
          anchor: ANCHOR,
          mode: "live",
          category: "marketing",
          status: "sent",
          retryable: true,
          to: "x@example.com",
          subject: "s",
          attempts: 1,
          createdAt: new Date(NOW.getTime() - ageDays * DAY),
        },
      });
    await row(`year:${id}`, 366);
    await row(`month:${id}`, 30);
    const old = new Date(NOW.getTime() - 400 * DAY);
    await store.upsertActivity(id, "run_old_event", old, { city: "Lyon" });
    await store.upsertActivity(id, "run_recent_event", NOW, { city: "Nantes" });

    expect((await run([], okSend(), { retention: false })).purged).toBe(0);
    expect((await store.getActivity(id, "run_old_event"))?.lastData).toEqual({ city: "Lyon" });

    expect((await run([], okSend())).purged).toBe(1);
    expect(await store.findSend(`year:${id}`)).toBeNull();
    expect(await store.findSend(`month:${id}`)).not.toBeNull();
    const cleared = await store.getActivity(id, "run_old_event");
    expect(cleared?.lastData ?? null).toBeNull();
    expect(cleared?.firstAt).toEqual(old);
    expect((await store.getActivity(id, "run_recent_event"))?.lastData).toEqual({ city: "Nantes" });
  });

  it("retention shorter than the longest step + grace + 1d throws", () => {
    const withStep = (after: "10d") =>
      sequence("r", { start: last("x"), steps: [step(after, { id: "s", template: tpl })] });
    const opts = { ...base, grace: "48h" as const, sequences: [withStep("10d")] };
    expect(() => nudge({ ...opts, retention: "7d" })).toThrow("retention must be at least 13d");
    expect(() => nudge({ ...opts, retention: "12.5d" })).toThrow("retention must be at least 13d");
    expect(() => nudge({ ...opts, retention: "13d" })).not.toThrow();
  });

  it("a second run the next hour skips already_sent and does not send", async () => {
    const id = await makeUser();
    const send = okSend();
    const seq = seqFor("run-twice", [id]);
    await run([seq], send);
    const report = await run([seq], send, {}, later(HOUR));
    expect(send).toHaveBeenCalledTimes(1);
    expect(report.perSequence["run-twice"]).toEqual({ sent: 0, dryRun: 0, failed: 0, skipped: { already_sent: 1 } });
  });

  it("dry_run renders but does not send, then live sends once", async () => {
    const id = await makeUser();
    const send = okSend();
    const seq = seqFor("run-dry", [id], { mode: "dry_run" });
    const report = await run([seq], send);
    expect(send).not.toHaveBeenCalled();
    expect(report.perSequence["run-dry"]).toMatchObject({ sent: 0, dryRun: 1 });
    expect(await store.findSend(sendKey("dry_run", "run-dry", "5d", id, ANCHOR))).toMatchObject({
      status: "dry_run",
      subject: "Hello",
      to: await emailOf(id),
    });

    await store.setMode("run-dry", "live", "admin");
    await run([seq], send, {}, later(HOUR));
    await run([seq], send, {}, later(2 * HOUR));
    expect(send).toHaveBeenCalledTimes(1);
    expect(await store.findSend(liveKey("run-dry", id))).toMatchObject({ status: "sent" });
  });

  it("a send that throws is retried, up to 3 attempts", async () => {
    const id = await makeUser();
    const send = vi.fn<Send>(async () => {
      throw new Error("provider refused");
    });
    const seq = seqFor("run-throws", [id]);
    const key = liveKey("run-throws", id);

    const first = await run([seq], send);
    expect(first.perSequence["run-throws"]).toMatchObject({ sent: 0, failed: 1 });
    expect(await store.findSend(key)).toMatchObject({
      status: "failed",
      retryable: true,
      error: "provider refused",
      attempts: 1,
    });

    await run([seq], send, {}, later(HOUR));
    await run([seq], send, {}, later(2 * HOUR));
    expect(await store.findSend(key)).toMatchObject({ status: "failed", attempts: 3 });
    const fourth = await run([seq], send, {}, later(3 * HOUR));
    expect(send).toHaveBeenCalledTimes(3);
    expect(fourth.perSequence["run-throws"].skipped).toEqual({ already_sent: 1 });
  });

  it("a send error is cut to its first line, 200 characters at most", async () => {
    const [a, b] = [await makeUser(), await makeUser()];
    const aEmail = await emailOf(a);
    const send = vi.fn<Send>(async (email) => {
      throw new Error(email.to === aEmail ? "x".repeat(600) : "provider refused\nparameters: secret@example.com");
    });
    await run([seqFor("run-long-error", [a, b])], send, { dailyBudget: 5 });
    expect((await store.findSend(liveKey("run-long-error", a)))?.error).toHaveLength(200);
    expect((await store.findSend(liveKey("run-long-error", b)))?.error).toBe("provider refused");
  });

  it("a send that never resolves times out, is not retryable, and the run goes on (Review Focus 4)", async () => {
    const [stuck, next] = [await makeUser(), await makeUser()];
    const stuckEmail = await emailOf(stuck);
    const send = vi.fn<Send>((email: OutgoingEmail) =>
      email.to === stuckEmail ? new Promise(() => {}) : Promise.resolve({ id: "re_2" }),
    );
    const seq = seqFor("run-timeout", [stuck, next]);
    const report = await run([seq], send, { sendTimeoutMs: 50 });
    expect(report.perSequence["run-timeout"]).toMatchObject({ sent: 1, failed: 1 });
    expect(await store.findSend(liveKey("run-timeout", stuck))).toMatchObject({
      status: "failed",
      retryable: false,
      error: "send timed out",
    });

    const again = await run([seq], send, { sendTimeoutMs: 50 }, later(HOUR));
    expect(send).toHaveBeenCalledTimes(2);
    expect(again.perSequence["run-timeout"].skipped).toEqual({ already_sent: 2 });
  });

  it("a row left claimed by a crash is never sent again", async () => {
    const id = await makeUser();
    const key = liveKey("run-crash", id);
    await store.claimSend({
      key,
      userId: id,
      sequence: "run-crash",
      step: "5d",
      anchor: ANCHOR,
      mode: "live",
      category: "marketing",
      status: "claimed",
      to: "x@example.com",
      subject: "",
    });
    const send = okSend();
    const report = await run([seqFor("run-crash", [id])], send);
    expect(send).not.toHaveBeenCalled();
    expect(report.perSequence["run-crash"].skipped).toEqual({ already_sent: 1 });
    expect(await store.findSend(key)).toMatchObject({ status: "claimed" });
  });

  it("a send that rejects at once when aborted is still a timeout, never retried", async () => {
    const id = await makeUser();
    const send = vi.fn<Send>(
      (_email, { signal }) =>
        new Promise((_, reject) => signal.addEventListener("abort", () => reject(new Error("aborted by the sender")))),
    );
    await run([seqFor("run-abort-race", [id])], send, { sendTimeoutMs: 50 });
    expect(await store.findSend(liveKey("run-abort-race", id))).toMatchObject({ status: "failed", retryable: false });
  });

  it("a template that never resolves fails with template timed out, not retryable", async () => {
    const id = await makeUser();
    const send = okSend();
    const template: Template = () => new Promise(() => {});
    const report = await run([seqFor("run-tpl-hangs", [id], { template })], send, { callbackTimeoutMs: 50 });
    expect(send).not.toHaveBeenCalled();
    expect(report.perSequence["run-tpl-hangs"]).toMatchObject({ failed: 1 });
    expect(await store.findSend(liveKey("run-tpl-hangs", id))).toMatchObject({
      status: "failed",
      retryable: false,
      error: "template timed out",
    });
  });

  it('a stillEligible that never resolves skips "error" and the run goes on', async () => {
    const id = await makeUser();
    const send = okSend();
    const seq = sequence("run-elig-hangs", {
      candidates: async () => [{ userId: id, anchor: ANCHOR }],
      steps: [step("5d", { id: "5d", template: tpl })],
      stillEligible: () => new Promise(() => {}),
      mode: "live",
    });
    const report = await run([seq, seqFor("run-elig-hangs-next", [await makeUser()])], send, {
      callbackTimeoutMs: 50,
    });
    expect(report.perSequence["run-elig-hangs"].skipped).toEqual({ error: 1 });
    expect(report.perSequence["run-elig-hangs-next"].sent).toBe(1);
  });

  it("a candidates() that never resolves fails its sequence with candidates timed out", async () => {
    const seq = sequence("run-cand-hangs", {
      candidates: () => new Promise(() => {}),
      steps: [step("5d", { id: "5d", template: tpl })],
      mode: "live",
    });
    const report = await run([seq], okSend(), { callbackTimeoutMs: 50 });
    expect(report.perSequence["run-cand-hangs"].error).toBe("candidates timed out");
  });

  it("an anchor derived from now (now - 7d each run) sends once across two runs an hour apart", async () => {
    const id = await makeUser();
    const send = okSend();
    const seq = sequence("run-now-anchor", {
      candidates: async ({ now }) => [{ userId: id, anchor: new Date(now.getTime() - 7 * DAY) }],
      steps: [step("7d", { id: "7d", template: tpl, category: "transactional" })],
      mode: "live",
    });
    await run([seq], send);
    const again = await run([seq], send, {}, later(HOUR));
    expect(send).toHaveBeenCalledTimes(1);
    expect(again.perSequence["run-now-anchor"].skipped).toEqual({ already_sent: 1 });
  });

  it("two invoices of one person: without ref the second is held back, with ref each gets its email", async () => {
    const invoices = [
      { id: "inv-a", dueAt: new Date(NOW.getTime() - 4 * DAY) },
      { id: "inv-b", dueAt: new Date(NOW.getTime() - 3.5 * DAY) },
    ];
    const seqWith = (id: string, userId: string, withRef: boolean) =>
      sequence(id, {
        candidates: async () =>
          invoices.map((i) => ({
            userId,
            anchor: i.dueAt,
            ...(withRef ? { ref: i.id } : {}),
            data: { invoice: i.id },
          })),
        steps: [step("3d", { id: "reminder", template: tpl, category: "transactional" })],
        mode: "live",
      });
    // First run: only invoice A is due (B is 12 hours short); second run: B is due too.
    const firstRun = new Date(NOW.getTime() - 0.9 * DAY);

    const plain = await makeUser();
    const plainSend = okSend();
    await run([seqWith("run-no-ref", plain, false)], plainSend, {}, firstRun);
    const plainAgain = await run([seqWith("run-no-ref", plain, false)], plainSend);
    expect(plainSend).toHaveBeenCalledTimes(1);
    expect(plainAgain.perSequence["run-no-ref"].skipped).toMatchObject({ already_sent: 2 });

    const refd = await makeUser();
    const refSend = okSend();
    await run([seqWith("run-ref", refd, true)], refSend, {}, firstRun);
    const refAgain = await run([seqWith("run-ref", refd, true)], refSend);
    expect(refSend).toHaveBeenCalledTimes(2);
    expect(refAgain.perSequence["run-ref"].sent).toBe(1);
    const rows = await h.adapter.findMany<{ key: string; ref: string | null }>({
      model: "nudgeSend",
      where: [{ field: "sequence", value: "run-ref" }],
    });
    expect(rows.map((r) => r.ref).sort()).toEqual(["inv-a", "inv-b"]);
    expect(rows.map((r) => r.key).sort()).toEqual(
      invoices.map((i) => sendKey("live", "run-ref", "reminder", refd, i.dueAt, undefined, i.id)).sort(),
    );
  });

  it("a row without a ref is held back by a row of the same person with a ref in the same chunk", async () => {
    const id = await makeUser();
    const send = okSend();
    const seq = sequence("run-mixed-ref", {
      candidates: async () => [
        { userId: id, anchor: ANCHOR, ref: "inv-a" },
        { userId: id, anchor: new Date(ANCHOR.getTime() + HOUR) },
      ],
      steps: [step("4d", { id: "4d", template: tpl, category: "transactional" })],
      mode: "live",
    });
    const report = await run([seq], send);
    expect(send).toHaveBeenCalledTimes(1);
    expect(report.perSequence["run-mixed-ref"].skipped).toEqual({ already_sent: 1 });
  });

  it("candidates(): a ref that is not a non-empty string is skipped error", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const id = await makeUser();
      const send = okSend();
      const seq = sequence("run-bad-ref", {
        candidates: async () => [
          { userId: id, anchor: ANCHOR, ref: "" },
          { userId: id, anchor: ANCHOR, ref: "x".repeat(129) },
          // Not a valid HTTP header value: providers send the key as Idempotency-Key.
          { userId: id, anchor: ANCHOR, ref: "facture-€" },
        ],
        steps: [step("5d", { id: "5d", template: tpl })],
        mode: "live",
      });
      const report = await run([seq], send);
      expect(send).not.toHaveBeenCalled();
      expect(report.perSequence["run-bad-ref"].skipped).toEqual({ error: 3 });
    } finally {
      warn.mockRestore();
    }
  });

  it("an activity anchor that moves between the scan and the send is not sent", async () => {
    const id = await makeUser();
    await store.upsertActivity(id, "run_reread", new Date(NOW.getTime() - 10 * DAY));
    const send = okSend();
    const seq = sequence("run-reread", {
      start: last("run_reread"),
      steps: [step("10d", { id: "10d", template: tpl })],
      // Runs right before the send: the person comes back in between.
      stillEligible: async ({ userId }) => {
        await store.upsertActivity(userId, "run_reread", new Date(NOW.getTime() - HOUR));
        return true;
      },
      mode: "live",
    });
    const report = await run([seq], send);
    expect(send).not.toHaveBeenCalled();
    expect(report.perSequence["run-reread"].skipped).toEqual({ stopped: 1 });
  });

  it("a template with no body fails with template returned no body (Review Focus 3)", async () => {
    const id = await makeUser();
    const send = okSend();
    const template: Template = () => ({ subject: "Only a subject" });
    const report = await run([seqFor("run-nobody", [id], { template })], send);
    expect(send).not.toHaveBeenCalled();
    expect(report.perSequence["run-nobody"]).toMatchObject({ failed: 1 });
    expect(await store.findSend(liveKey("run-nobody", id))).toMatchObject({
      status: "failed",
      retryable: false,
      error: "template returned no body",
    });
  });

  it("a template that throws fails, not retryable, with its message", async () => {
    const id = await makeUser();
    const send = okSend();
    const template: Template = () => {
      throw new Error("missing data.price");
    };
    await run([seqFor("run-tpl-throws", [id], { template })], send);
    expect(send).not.toHaveBeenCalled();
    expect(await store.findSend(liveKey("run-tpl-throws", id))).toMatchObject({
      status: "failed",
      retryable: false,
      error: "missing data.price",
    });
  });

  it("a react template without a render option fails with the render message", async () => {
    const id = await makeUser();
    const send = okSend();
    const template: Template = () => ({ subject: "React", react: { type: "div" } }) as EmailContent;
    await run([seqFor("run-react-missing", [id], { template })], send);
    expect(send).not.toHaveBeenCalled();
    expect(await store.findSend(liveKey("run-react-missing", id))).toMatchObject({
      status: "failed",
      retryable: false,
      error: "pass a render option to use react templates",
    });
  });

  it("the render option turns react into html", async () => {
    const render = vi.fn(async () => "<p>hi</p>");
    const id = await makeUser();
    const send = okSend();
    const element = { type: "div" };
    const template: Template = () => ({ subject: "React", react: element });
    await run([seqFor("run-react", [id], { template })], send, { render });
    expect(send.mock.calls[0][0]).toMatchObject({ html: "<p>hi</p>" });
    expect(send.mock.calls[0][0]).not.toHaveProperty("react");
    expect(render).toHaveBeenCalledWith(element);
  });

  it("replyTo and tags reach send", async () => {
    const id = await makeUser();
    const send = okSend();
    const template: Template = () => ({ subject: "s", text: "t", replyTo: "a@b.co", tags: { kind: "welcome" } });
    await run([seqFor("run-reply", [id], { template })], send);
    expect(send.mock.calls[0][0]).toMatchObject({ replyTo: "a@b.co", tags: { kind: "welcome" } });
  });

  it("send receives a signal aborted on timeout; the row is failed, not retryable", async () => {
    const id = await makeUser();
    let seen: AbortSignal | undefined;
    const send = vi.fn<Send>((_, { signal }) => {
      seen = signal;
      return new Promise<never>(() => {});
    });
    const report = await run([seqFor("run-send-abort", [id])], send, { sendTimeoutMs: 50 });
    expect(seen?.aborted).toBe(true);
    expect(report.perSequence["run-send-abort"].failed).toBe(1);
    expect(await store.findSend(liveKey("run-send-abort", id))).toMatchObject({
      status: "failed",
      retryable: false,
      error: "send timed out",
    });
  });

  it("a template receives a signal aborted on timeout", async () => {
    const id = await makeUser();
    let seen: AbortSignal | undefined;
    const template: Template = ({ signal }) => {
      seen = signal;
      return new Promise<never>(() => {});
    };
    await run([seqFor("run-tpl-abort", [id], { template })], okSend(), { callbackTimeoutMs: 50 });
    expect(seen?.aborted).toBe(true);
  });

  it("maxPerRun 2 with 5 due: 2 sent, tripped", async () => {
    const users = [];
    for (let i = 0; i < 5; i++) users.push(await makeUser());
    const send = okSend();
    const report = await run([seqFor("run-breaker", users), seqFor("run-breaker-b", users)], send, { maxPerRun: 2 });
    expect(send).toHaveBeenCalledTimes(2);
    expect(report).toMatchObject({ tripped: true, stoppedBy: "maxPerRun" });
    expect(report.perSequence["run-breaker"].sent).toBe(2);
    expect(report.perSequence["run-breaker-b"]).toEqual({ sent: 0, dryRun: 0, failed: 0, skipped: {} });
  });

  it("dry_run claims do not count toward maxPerRun", async () => {
    const users = [];
    for (let i = 0; i < 3; i++) users.push(await makeUser());
    const send = okSend();
    const report = await run(
      [seqFor("run-breaker-dry", users, { mode: "dry_run" }), seqFor("run-breaker-live", users.slice(0, 2))],
      send,
      { maxPerRun: 2 },
    );
    expect(report.perSequence["run-breaker-dry"].dryRun).toBe(3);
    expect(report.perSequence["run-breaker-live"].sent).toBe(2);
    expect(report.tripped).toBe(false);
  });

  it("maxPerRun 2 with exactly 2 due: not tripped", async () => {
    const users = [await makeUser(), await makeUser()];
    const report = await run([seqFor("run-breaker-exact", users)], okSend(), { maxPerRun: 2 });
    expect(report.tripped).toBe(false);
  });

  it("budget: a person on two rows of one sequence gets one email a day (the rows are checked together)", async () => {
    const id = await makeUser();
    const seq = sequence("run-budget-rows", {
      candidates: async () => [
        { userId: id, anchor: ANCHOR },
        { userId: id, anchor: new Date(ANCHOR.getTime() - 5 * DAY) },
      ],
      steps: [step("5d", { id: "5d", template: tpl }), step("10d", { id: "10d", template: tpl })],
      mode: "live",
    });
    const send = okSend();
    const report = await run([seq], send);
    expect(send).toHaveBeenCalledTimes(1);
    expect(report.perSequence["run-budget-rows"]).toMatchObject({ sent: 1, skipped: { budget: 1 } });
  });

  it("the same step to the same person on two anchors in one run goes once", async () => {
    const id = await makeUser();
    const seq = sequence("run-same-step", {
      candidates: async () => [
        { userId: id, anchor: ANCHOR },
        { userId: id, anchor: new Date(ANCHOR.getTime() - HOUR) },
      ],
      steps: [step("5d", { id: "5d", template: tpl, category: "transactional" })],
      mode: "live",
    });
    const send = okSend();
    const report = await run([seq], send);
    expect(send).toHaveBeenCalledTimes(1);
    expect(report.perSequence["run-same-step"]).toMatchObject({ sent: 1, skipped: { already_sent: 1 } });
  });

  it("budget: the first sequence in config is sent, the second waits for the next day inside the grace", async () => {
    const id = await makeUser();
    const send = okSend();
    const seqs = [seqFor("run-budget-a", [id]), seqFor("run-budget-b", [id])];
    const today = await run(seqs, send);
    expect(today.perSequence["run-budget-a"].sent).toBe(1);
    expect(today.perSequence["run-budget-b"].skipped).toEqual({ budget: 1 });

    const tomorrow = await run(seqs, send, {}, later(25 * HOUR));
    expect(tomorrow.perSequence["run-budget-b"].sent).toBe(1);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("testRecipient replaces the recipient, in the email and the row", async () => {
    const id = await makeUser();
    const send = okSend();
    // A stray to (or from) in the template's result must not bypass testRecipient.
    const template = (() => ({ subject: "Hello", text: "Body", to: "real@example.com", from: "x@y.co" })) as Template;
    await run([seqFor("run-test-to", [id], { template })], send, { testRecipient: "qa@example.com" });
    expect(send.mock.calls[0][0]).toMatchObject({ to: "qa@example.com", from: "test@example.com" });
    expect(await store.findSend(liveKey("run-test-to", id))).toMatchObject({ to: "qa@example.com" });
  });

  it("a marketing email carries both List-Unsubscribe headers, a transactional one none", async () => {
    const id = await makeUser();
    const send = okSend();
    const template = vi.fn(tpl);
    await run([seqFor("run-mkt", [id], { template })], send);
    const { headers } = send.mock.calls[0][0];
    const url = template.mock.calls[0][0].unsubscribeUrl as string;
    expect(url).toMatch(/^http:\/\/localhost:3000\/api\/auth\/nudge\/unsubscribe\?t=/);
    expect(headers).toEqual({
      "List-Unsubscribe": `<${url}>`,
      "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
    });
    const token = new URL(url).searchParams.get("t") as string;
    expect(await verifyUnsubscribe("test-nudge-secret-test-nudge-secret", token)).toEqual({
      userId: id,
      scope: "run-mkt",
    });

    const other = await makeUser();
    const tx = vi.fn(tpl);
    await run([seqFor("run-tx", [other], { category: "transactional", template: tx })], send);
    expect(send.mock.calls[1][0].headers).toEqual({});
    expect(tx.mock.calls[0][0].unsubscribeUrl).toBeUndefined();
  });
  it('a stillEligible that throws for one user skips that user with "error" and still sends to the others', async () => {
    const [bad, good, bad2] = [await makeUser(), await makeUser(), await makeUser()];
    const send = okSend();
    const seq = sequence("run-elig-throws", {
      candidates: async () => [bad, good, bad2].map((userId) => ({ userId, anchor: ANCHOR })),
      steps: [step("5d", { id: "5d", template: tpl })],
      stillEligible: ({ userId }) => {
        if (userId !== good) throw new Error("boom");
        return true;
      },
      mode: "live",
    });
    const report = await run([seq], send);
    expect(report.perSequence["run-elig-throws"]).toEqual({ sent: 1, dryRun: 0, failed: 0, skipped: { error: 2 } });
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0].to).toBe(await emailOf(good));
    expect(error).toHaveBeenCalledTimes(1);
    expect(error).toHaveBeenCalledWith(
      `[better-nudge] sequence run-elig-throws: a stop condition, stillEligible, canReceive, timeZone or recipients threw for user ${bad}: boom`,
    );
  });

  it("a candidates() that throws marks that sequence with error and the next sequence still sends", async () => {
    const id = await makeUser();
    const send = okSend();
    const broken = sequence("run-cand-throws", {
      candidates: async () => {
        throw new Error("crm down");
      },
      steps: [step("5d", { id: "5d", template: tpl })],
      mode: "live",
    });
    const report = await run([broken, seqFor("run-cand-next", [id])], send);
    expect(report.perSequence["run-cand-throws"]).toEqual({
      sent: 0,
      dryRun: 0,
      failed: 0,
      skipped: {},
      error: "crm down",
    });
    expect(report.perSequence["run-cand-next"].sent).toBe(1);
    expect(error).toHaveBeenCalledWith("[better-nudge] sequence run-cand-throws failed: crm down");
  });

  it("a finishSend DB failure in one sequence does not stop the next sequence", async () => {
    const [a, b] = [await makeUser(), await makeUser()];
    const send = okSend();
    const flaky: Store = {
      ...store,
      finishSend: async (key, patch) => {
        if (key.includes(":run-finish-a:")) throw new Error("db write failed");
        return store.finishSend(key, patch);
      },
    };
    const report = await run([seqFor("run-finish-a", [a]), seqFor("run-finish-b", [b])], send, {}, NOW, flaky);
    expect(report.perSequence["run-finish-a"].error).toBe("db write failed");
    expect(report.perSequence["run-finish-b"].sent).toBe(1);
    expect(send).toHaveBeenCalledTimes(2);
    expect(await store.findSend(liveKey("run-finish-a", a))).toMatchObject({ status: "claimed" });

    const again = await run([seqFor("run-finish-a", [a])], send, {}, later(HOUR));
    expect(again.perSequence["run-finish-a"].skipped).toEqual({ already_sent: 1 });
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("a duplicate claim (no unique index) is not sent and is logged once", async () => {
    const [a, b] = [await makeUser(), await makeUser()];
    const send = okSend();
    // As if the key's unique index were missing: every claim finds a twin row.
    const noIndex: Store = { ...store, claimSend: async () => "duplicate" as const };
    const report = await run([seqFor("run-dup", [a, b])], send, { dailyBudget: 5 }, NOW, noIndex);
    expect(send).not.toHaveBeenCalled();
    expect(report.perSequence["run-dup"]).toMatchObject({ sent: 0, failed: 2 });
    expect(error).toHaveBeenCalledTimes(1);
    expect(error).toHaveBeenCalledWith(
      "[better-nudge] duplicate claims: nudgeSend.key has no unique index, those emails were not sent",
    );
  });

  it("the report line is emitted even when a sequence fails", async () => {
    const broken = sequence("run-report-fails", {
      candidates: async () => {
        throw new Error("nope");
      },
      steps: [step("5d", { id: "5d", template: tpl })],
      mode: "live",
    });
    const report = await run([broken], okSend());
    expect(info).toHaveBeenCalledTimes(1);
    const line = JSON.parse(info.mock.calls[0][0] as string);
    expect(line).toEqual({ nudge: "run", ...report });
    expect(line.perSequence["run-report-fails"].error).toBe("nope");
  });

  it("outside the send window nothing is claimed; inside it the email goes", async () => {
    const id = await makeUser();
    const early = new Date("2026-11-28T05:00:00.000Z"); // 06:00 in Paris
    const seq = sequence("run-window", {
      candidates: async ({ now }) => [{ userId: id, anchor: new Date(now.getTime() - 5 * DAY) }],
      steps: [step("5d", { id: "5d", template: tpl })],
      mode: "live",
    });
    const sendWindow = { from: 9, to: 20, defaultTimeZone: "Europe/Paris" };
    const countSends = () =>
      h.adapter.count({ model: "nudgeSend", where: [{ field: "sequence", value: "run-window" }] });
    const send = okSend();
    const report = await run([seq], send, { sendWindow }, early);
    expect(report.perSequence["run-window"].skipped).toEqual({ outside_hours: 1 });
    expect(send).not.toHaveBeenCalled();
    expect(await countSends()).toBe(0);
    // 08:00 UTC is 09:00 in Paris.
    const open = await run([seq], send, { sendWindow }, new Date("2026-11-28T08:00:00.000Z"));
    expect(open.perSequence["run-window"].sent).toBe(1);
    expect(await countSends()).toBe(1);
  });

  it.each([
    ["all", "marketing", "unsubscribed"],
    ["suppressed", "transactional", "suppressed"],
  ] as const)(
    "an unsubscribe (%s) recorded after a row's checks stops its send (%s)",
    async (scope, category, reason) => {
      const [a, b] = [await makeUser(), await makeUser()];
      // canReceive runs in the checks, before the rows that pass are read again right before their sends.
      const canReceive = vi.fn(async (user: { id: string }) => {
        if (user.id === b) await store.unsubscribe(b, scope);
        return true;
      });
      const send = okSend();
      const id = `run-late-${scope}`;
      const report = await run([seqFor(id, [a, b], { category })], send, { canReceive });
      expect(send).toHaveBeenCalledTimes(1);
      expect(report.perSequence[id]).toEqual({ sent: 1, dryRun: 0, failed: 0, skipped: { [reason]: 1 } });
      expect(await store.findSend(liveKey(id, b))).toBeNull();
    },
  );

  it("a row is sent on data read at most 5 s before: an unsubscribe during an earlier send counts once that read is older", async () => {
    const [a, b, c, d] = [await makeUser(), await makeUser(), await makeUser(), await makeUser()];
    const [toA, toC] = [await emailOf(a), await emailOf(c)];
    const clock = skewClock();
    try {
      const send = vi.fn<Send>(async (email) => {
        // Within the window: b unsubscribes while a is sent, and b was read again before a's send.
        if (email.to === toA) await store.unsubscribe(b, "all");
        // Past the window: d unsubscribes while c is sent, then 5 s pass before d's send.
        if (email.to === toC) {
          await store.unsubscribe(d, "all");
          clock.skew += 5000;
        }
        return { id: "re_1" };
      });
      const report = await run([seqFor("run-window-read", [a, b, c, d])], send);
      expect(send.mock.calls.map(([email]) => email.to)).toEqual([toA, await emailOf(b), toC]);
      expect(report.perSequence["run-window-read"].skipped).toEqual({ unsubscribed: 1 });
    } finally {
      clock.restore();
    }
  });

  it("a stop event or an unverified address recorded after a row's checks skips its send", async () => {
    const [a, b, c] = [await makeUser(), await makeUser(), await makeUser()];
    // canReceive runs in the checks, after the stop conditions and the verified address were read for these rows.
    const canReceive = vi.fn(async (user: { id: string }) => {
      if (user.id === b) await store.upsertActivity(b, "paid", new Date());
      if (user.id === c)
        await h.adapter.update({
          model: "user",
          where: [{ field: "id", value: c }],
          update: { email: "c-new@example.com", emailVerified: false },
        });
      return true;
    });
    const seq = sequence("run-late-stop", {
      candidates: async () => [a, b, c].map((userId) => ({ userId, anchor: ANCHOR })),
      steps: [step("5d", { id: "5d", template: tpl })],
      stopWhen: on("paid"),
      mode: "live",
    });
    const send = okSend();
    const report = await run([seq], send, { canReceive });
    expect(send.mock.calls.map(([email]) => email.to)).toEqual([await emailOf(a)]);
    expect(report.perSequence["run-late-stop"].skipped).toEqual({ stopped: 1, unverified: 1 });
  });

  it("past 5 s the rows left are checked again: a stop event or a callback's new answer during an earlier send counts", async () => {
    const [a, b, c] = [await makeUser(), await makeUser(), await makeUser()];
    const toA = await emailOf(a);
    const ineligible = new Set<string>();
    const stillEligible = vi.fn(async ({ userId }: { userId: string }) => !ineligible.has(userId));
    const seq = sequence("run-late-recheck", {
      candidates: async () => [a, b, c].map((userId) => ({ userId, anchor: ANCHOR })),
      steps: [step("5d", { id: "5d", template: tpl })],
      stopWhen: on("paid"),
      stillEligible,
      mode: "live",
    });
    const clock = skewClock();
    try {
      const send = vi.fn<Send>(async (email) => {
        if (email.to === toA) {
          await store.upsertActivity(b, "paid", new Date());
          ineligible.add(c);
          clock.skew += 5000;
        }
        return { id: "re_1" };
      });
      const report = await run([seq], send);
      expect(send.mock.calls.map(([email]) => email.to)).toEqual([toA]);
      expect(report.perSequence["run-late-recheck"].skipped).toEqual({ stopped: 1, not_eligible: 1 });
      // Once per row, then again for c on the newer read (b stops before it, on its stop event).
      expect(stillEligible).toHaveBeenCalledTimes(4);
    } finally {
      clock.restore();
    }
  });

  it("a send that failed for good on one anchor blocks the same step on another anchor; a retryable failure does not", async () => {
    const [x, y] = [await makeUser(), await makeUser()];
    const step5 = step("5d", { id: "5d", template: tpl, category: "transactional" });
    const seqAt = (anchor: Date) =>
      sequence("run-other-anchor", {
        candidates: async () => [x, y].map((userId) => ({ userId, anchor })),
        steps: [step5],
        mode: "live",
      });
    const toX = await emailOf(x);
    const first = vi.fn<Send>(async (email) => {
      // x: the email may have left; y: the provider refused it before taking it.
      throw Object.assign(new Error("boom"), { retryable: email.to !== toX });
    });
    expect((await run([seqAt(ANCHOR)], first)).perSequence["run-other-anchor"].failed).toBe(2);
    const second = okSend();
    const report = await run([seqAt(new Date(ANCHOR.getTime() - HOUR))], second);
    expect(second.mock.calls.map(([email]) => email.to)).toEqual([await emailOf(y)]);
    expect(report.perSequence["run-other-anchor"]).toMatchObject({ sent: 1, skipped: { already_sent: 1 } });
  });

  it("a retryable failure is not claimed again in the same run when candidates() returns its row again later", async () => {
    const x = await makeUser();
    const others = await Promise.all(Array.from({ length: 51 }, () => makeUser()));
    const toX = await emailOf(x);
    const seq = sequence("run-repeat-row", {
      // The second x row lands in the next chunk of 50 checks.
      candidates: async () => [x, ...others, x].map((userId) => ({ userId, anchor: ANCHOR })),
      steps: [step("5d", { id: "5d", template: tpl })],
      mode: "live",
    });
    const send = vi.fn<Send>(async (email) => {
      if (email.to === toX) throw new Error("503");
      return { id: "re_1" };
    });
    const report = await run([seq], send);
    expect(send.mock.calls.filter(([email]) => email.to === toX)).toHaveLength(1);
    expect(report.perSequence["run-repeat-row"]).toMatchObject({ sent: 51, failed: 1, skipped: { already_sent: 1 } });
    expect(await store.findSend(liveKey("run-repeat-row", x))).toMatchObject({ status: "failed", attempts: 1 });
  });

  it("a row that passes its checks and whose send fails holds back a later row of the same person in the chunk", async () => {
    const x = await makeUser();
    const seq = sequence("run-held-back", {
      candidates: async () => [
        { userId: x, anchor: ANCHOR },
        { userId: x, anchor: new Date(ANCHOR.getTime() - HOUR) },
      ],
      steps: [step("5d", { id: "5d", template: tpl, category: "transactional" })],
      mode: "live",
    });
    const send = vi.fn<Send>(async () => {
      throw new Error("503");
    });
    const report = await run([seq], send);
    // Counted as sent for the rows after it when it passed: missed this run, never sent twice.
    expect(send).toHaveBeenCalledTimes(1);
    expect(report.perSequence["run-held-back"]).toMatchObject({ sent: 0, failed: 1, skipped: { already_sent: 1 } });
  });
});
